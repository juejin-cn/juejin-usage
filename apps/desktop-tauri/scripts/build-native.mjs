import { nativeBuildEnvironment } from './signing-env.mjs';
import { dmgEnvironment, verifyDmgCompression } from './dmg-compression.mjs';
import { prepareMacSigningKeychain } from './release-keychain.mjs';
import { stageSignedAppex, verifyEmbeddedWidget, writeWidgetBundleConfig } from './embed-macos-widget.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const app=fileURLToPath(new URL('..',import.meta.url));
const cli=fileURLToPath(new URL('../node_modules/@tauri-apps/cli/tauri.js',import.meta.url));
// Seal candidate bundles with an ad-hoc signature. This is not Developer ID
// signing or notarization; explicit release credentials take precedence.
const nativeEnv=nativeBuildEnvironment(process.env,process.platform,process.argv.includes('--debug'));
// Do not collect stale updater archives/signatures from a previous build.
const profile=process.argv.includes('--debug')?'debug':'release';
const bundleRoot=join(app,'src-tauri/target',profile,'bundle');
const compressDmg=process.platform==='darwin'&&profile==='release';
// macOS size experiments retain loop vectorization (opt-level=s) and use
// whole-program LTO. Leave other platforms and explicit experiment overrides alone.
if(compressDmg&&!nativeEnv.CARGO_PROFILE_RELEASE_LTO)nativeEnv.CARGO_PROFILE_RELEASE_LTO='fat';
const dmgTools=dmgEnvironment(nativeEnv,join(bundleRoot,'macos'),compressDmg);
const env=dmgTools.env;
const signing=prepareMacSigningKeychain(nativeEnv);

// Tauri's DMG bundling runs a generated bundle_dmg.sh whose hdiutil detach
// gives up after 3 retries (~6s). GitHub macOS runners frequently keep the
// interstitial volume busy longer, which surfaces as flaky "couldn't eject
// diskX - Resource busy" failures. Detect that step from the filesystem
// (bundle_dmg.sh exists but no .dmg was produced) rather than from the
// error message, and retry the bundle round after force-unloading any
// still-mounted interstitial volume.
const isMac=process.platform==='darwin';
function isDmgStepFailure(){
  const dmgDir=join(bundleRoot,'dmg');
  if(!existsSync(dmgDir)) return false;
  const files=readdirSync(dmgDir);
  return files.includes('bundle_dmg.sh')&&!files.some(f=>f.endsWith('.dmg'));
}
function cleanupMountedVolumes(){
  if(!isMac) return;
  const out=spawnSync('hdiutil',['info','-plist'],{encoding:'utf8'});
  const volumes=[...(out.stdout||'').matchAll(/<string>(\/Volumes\/[^<]+)<\/string>/g)].map(m=>m[1]);
  for(const volume of volumes){
    if(!/Usage|Tauri/i.test(volume)) continue;
    const detach=spawnSync('hdiutil',['detach',volume,'-force'],{encoding:'utf8'});
    console.log(`[desktop-tauri:build] ${detach.status===0?'Unloaded':'Force-unload failed for'} ${volume}`);
  }
}
function runBundle(extraArgs=[]){
  execFileSync(process.execPath,[cli,'build','--features','custom-protocol',...process.argv.slice(2),...extraArgs],{cwd:app,env,stdio:'inherit'});
}
try{
  rmSync(bundleRoot,{recursive:true,force:true});
  const extraArgs=[];
  if(isMac){
    // Sign the widget before Tauri copies it into the app, notarizes, and writes the DMG.
    stageSignedAppex({
      profile,
      identity:nativeEnv.APPLE_SIGNING_IDENTITY,
      keychainPath:signing.keychainPath,
      timestamp:profile==='release'&&nativeEnv.APPLE_SIGNING_IDENTITY!=='-',
      env:nativeEnv,
    });
    writeWidgetBundleConfig(profile);
    extraArgs.push('--config','src-tauri/tauri.widget.generated.json');
  }
  try{
    runBundle(extraArgs);
  }catch(error){
    if(!isMac||!isDmgStepFailure()) throw error;
    cleanupMountedVolumes();
    console.log('[desktop-tauri:build] DMG bundling hit a busy interstitial volume; retrying the bundle round');
    runBundle(extraArgs);
  }
  if (isMac) {
    const appPath = join(bundleRoot, 'macos/Juejin Usage.app');
    if (!existsSync(appPath)) throw new Error(`Missing macOS app bundle: ${appPath}`);
    verifyEmbeddedWidget(appPath);
    execFileSync('codesign',['--verify','--deep','--strict',appPath],{stdio:'inherit'});
  }
  if(compressDmg)verifyDmgCompression(join(bundleRoot,'dmg'));
}finally{
  signing.cleanup();
  dmgTools.cleanup();
}
