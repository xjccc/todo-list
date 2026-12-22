import { windowsBuildArguments } from "../scripts/build-windows.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, copyFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateVersions, projectVersion, stagePackages, verifyPackages, verifyReleaseReceipt } from "../scripts/ci-release.mjs";

const version = "0.1.0";
const metadata = {
  pkg: { name:"todo-list", version }, tauri:{version},
  cargo:`[package]\nname = "todo-list"\nversion = "${version}"\n[dependencies]\n`,
  lock:`version = 4\n\n[[package]]\nname = "other"\nversion = "9.0.0"\n\n[[package]]\nname = "todo-list"\nversion = "${version}"\n`,
};

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),"todo-release-test-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,"src-tauri"));
  await mkdir(join(root,"docs"));
  await writeFile(join(root,"docs/release-notes.md"),"# fixture\n\n## 0.1.0\nSynthetic release notes.\n");
  await writeFile(join(root,"package.json"),JSON.stringify(metadata.pkg));
  await writeFile(join(root,"src-tauri/tauri.conf.json"),JSON.stringify(metadata.tauri));
  await writeFile(join(root,"src-tauri/Cargo.toml"),metadata.cargo);
  await writeFile(join(root,"src-tauri/Cargo.lock"),metadata.lock);
  return root;
}
async function bundle(root,target,kind,name,bytes="synthetic-not-a-real-installer"){
  const directory=join(root,"src-tauri","target",target,"release","bundle",kind);
  await mkdir(directory,{recursive:true});
  const path=join(directory,name);
  await writeFile(path,bytes);
  return path;
}
async function stageSigned(root){
  await bundle(root,"universal-apple-darwin","dmg","测试_0.1.0_universal.dmg");
  await bundle(root,"universal-apple-darwin","macos","测试.app.tar.gz");
  await bundle(root,"universal-apple-darwin","macos","测试.app.tar.gz.sig","synthetic-fixture-signature-not-a-real-key");
  await bundle(root,"x86_64-pc-windows-msvc","nsis","测试_0.1.0_x64-setup.exe");
  await bundle(root,"x86_64-pc-windows-msvc","nsis","测试_0.1.0_x64-setup.exe.sig","synthetic-fixture-signature-not-a-real-key");
  await bundle(root,"x86_64-pc-windows-msvc","msi","测试_0.1.0_x64.msi");
  await bundle(root,"x86_64-pc-windows-msvc","msi","测试_0.1.0_x64.msi.sig","synthetic-fixture-signature-not-a-real-key");
  await stagePackages(root,"release","universal-apple-darwin",join(root,"mac"));
  await stagePackages(root,"release","x86_64-pc-windows-msvc",join(root,"win"));
  const merged=join(root,"combined");await mkdir(merged);
  for(const dir of ["mac","win"]){
    for(const name of await readdir(join(root,dir))) await copyFile(join(root,dir,name),join(merged,name));
  }
  return merged;
}

test("project metadata and exact stable tag",async()=>{
  const actual=JSON.parse(await readFile(join(process.cwd(),"package.json"),"utf8")).version;
  assert.equal(await projectVersion(process.cwd(),`v${actual}`),actual);
  assert.equal(validateVersions(metadata),version);
  const nextVersion="0.2.0";
  const next={pkg:{...metadata.pkg,version:nextVersion},tauri:{version:nextVersion},cargo:metadata.cargo.replace(version,nextVersion),lock:metadata.lock.replace(version,nextVersion)};
  assert.equal(validateVersions(next,"v0.2.0"),nextVersion);
  assert.throws(()=>validateVersions(next,"v0.1.0"),/Tag/);
  for(const tag of ["0.1.0","v0.1.1","v01.1.0","v0.1.0-rc.1","v0.1.0/foo"]) assert.throws(()=>validateVersions(metadata,tag),/Tag/);
});
test("reject inconsistent Cargo, tauri, lock and non-stable version",()=>{
  assert.throws(()=>validateVersions({...metadata,cargo:metadata.cargo.replace(version,"0.2.0")}),/same version/);
  assert.throws(()=>validateVersions({...metadata,tauri:{version:"0.2.0"}}),/same version/);
  assert.throws(()=>validateVersions({...metadata,lock:metadata.lock.replace(version,"0.2.0")}),/same version/);
  assert.throws(()=>validateVersions({...metadata,pkg:{...metadata.pkg,version:"0.1.0-rc"}}),/stable/);
  assert.throws(()=>validateVersions({...metadata,lock:metadata.lock+metadata.lock}),/same version/);
});
test("test installers labeled unnotarized/unsigned, digest and no overwrite",async t=>{
  const root=await fixture(t);
  await bundle(root,"aarch64-apple-darwin","dmg","中文.dmg");
  const output=join(root,"mac-ci");
  await stagePackages(root,"ci","aarch64-apple-darwin",output);
  const name="todo-list-0.1.0-macos-arm64-ADHOC-UNNOTARIZED.dmg";
  assert.deepEqual((await readdir(output)).sort(),[name,name+".sha256"].sort());
  assert.match(await readFile(join(output,name+".sha256"),"utf8"),/^\w{64}  todo-list-/);
  await assert.rejects(stagePackages(root,"ci","aarch64-apple-darwin",output),/EEXIST/);
  await assert.rejects(stagePackages(root,"release","aarch64-apple-darwin",join(root,"bad")),/mode\/target/);
});
test("missing, duplicate and empty installers fail closed",async t=>{
  const root=await fixture(t);
  await bundle(root,"x86_64-pc-windows-msvc","nsis","app.exe");
  await assert.rejects(stagePackages(root,"ci","x86_64-pc-windows-msvc",join(root,"missing")));
  await bundle(root,"x86_64-pc-windows-msvc","msi","first.msi");
  await bundle(root,"x86_64-pc-windows-msvc","msi","second.msi");
  await assert.rejects(stagePackages(root,"ci","x86_64-pc-windows-msvc",join(root,"duplicate")),/exactly one/);
  await bundle(root,"aarch64-apple-darwin","dmg","empty.dmg","");
  await assert.rejects(stagePackages(root,"ci","aarch64-apple-darwin",join(root,"empty")),/Empty/);
});
test("signed-type installer/archive/signature fixtures and manifest have exact checksums",async t=>{
  const root=await fixture(t);
  const merged=await stageSigned(root);
  await verifyPackages(root,"v0.1.0",merged);
  const sums=await readFile(join(merged,"SHA256SUMS.txt"),"utf8");
  assert.equal(sums.trim().split("\n").length,8);
  const manifest=JSON.parse(await readFile(join(merged,"latest.json"),"utf8"));
  assert.equal(manifest.version,"0.1.0");
  assert.deepEqual(manifest.platforms["darwin-aarch64"],manifest.platforms["darwin-x86_64"]);
  assert.match(manifest.platforms["windows-x86_64-msi"].url,/v0.1.0\/todo-list-0.1.0-windows-x64-signed.msi$/);
  assert.match(manifest.platforms["windows-x86_64-nsis"].url,/signed-setup.exe$/);
  assert.equal(manifest.platforms["windows-x86_64-msi"].signature,"synthetic-fixture-signature-not-a-real-key");
  assert.match(sums,/latest.json/);
  assert.match(sums,/macos-universal-notarized\.dmg/);
  assert.match(sums,/windows-x64-signed-setup\.exe/);
  assert.match(sums,/windows-x64-signed\.msi/);
});
test("release rejects changed package, extra unsigned artifact and missing digest",async t=>{
  const root=await fixture(t);
  const merged=await stageSigned(root);
  const win="todo-list-0.1.0-windows-x64-signed.msi";
  await writeFile(join(merged,win),"changed");
  await assert.rejects(verifyPackages(root,"v0.1.0",merged),/Digest mismatch/);
  await copyFile(join(root,"win",win),join(merged,win));
  await writeFile(join(merged,"UNSIGNED.exe"),"untrusted");
  await assert.rejects(verifyPackages(root,"v0.1.0",merged),/package list/);
  await rm(join(merged,"UNSIGNED.exe"));
  await rm(join(merged,win+".sha256"));
  await assert.rejects(verifyPackages(root,"v0.1.0",merged),/package list/);
});

test("remote draft receipt requires correct version, draft state, exact assets and byte size",async t=>{
  const root=await fixture(t);
  const merged=await stageSigned(root);
  await verifyPackages(root,"v0.1.0",merged);
  const names=(await readdir(merged)).filter(name=>!name.endsWith(".sha256"));
  const assets=await Promise.all(names.map(async name=>({name,size:(await stat(join(merged,name))).size})));
  const receipt=join(root,"receipt.json");
  const write=async value=>writeFile(receipt,JSON.stringify(value));
  await write({tagName:"v0.1.0",isDraft:true,assets});
  await verifyReleaseReceipt(root,"v0.1.0",merged,receipt);
  await write({tagName:"v0.1.0",isDraft:false,assets});
  await assert.rejects(verifyReleaseReceipt(root,"v0.1.0",merged,receipt),/draft/);
  await write({tagName:"v0.1.0",isDraft:true,assets:assets.slice(1)});
  await assert.rejects(verifyReleaseReceipt(root,"v0.1.0",merged,receipt),/incomplete/);
  await write({tagName:"v0.1.0",isDraft:true,assets:assets.map((a,i)=>i===0?{...a,size:a.size+1}:a)});
  await assert.rejects(verifyReleaseReceipt(root,"v0.1.0",merged,receipt),/size mismatch/);
});

test("release stage rejects missing updater signature",async t=>{
  const root=await fixture(t);
  await bundle(root,"universal-apple-darwin","dmg","test.dmg");
  await bundle(root,"universal-apple-darwin","macos","test.app.tar.gz");
  await assert.rejects(stagePackages(root,"release","universal-apple-darwin",join(root,"missing-sig")));
});

test("Windows direct argv keeps bundle types and cargo delimiter, release never uses no-sign",()=>{
 const base=["build","--ci","--target","x86_64-pc-windows-msvc","--bundles","nsis","msi"];
 assert.deepEqual(windowsBuildArguments("ci"),[...base,"--no-sign","--","--locked"]);
 const paths=["C:/path with space/signing.json","C:/path with space/updater.json"];
 assert.deepEqual(windowsBuildArguments("release",paths),[...base,"--config",paths[0],"--config",paths[1],"--","--locked"]);
 assert.throws(()=>windowsBuildArguments("release",[]));
 assert.throws(()=>windowsBuildArguments("ci",["config.json"]));
});

test("Chinese product retains its identity with a single matching WiX locale",async()=>{
 const config=JSON.parse(await readFile("src-tauri/tauri.conf.json","utf8"));
 assert.equal(config.productName,"待办清单");
 assert.equal(config.identifier,"wang.xjccc.todolist");
 assert.equal(config.bundle.windows.wix.language,"zh-CN");
});
