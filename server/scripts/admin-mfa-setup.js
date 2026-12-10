/** SSH-only enrollment/recovery. The random setup code is read from stdin, never logged. */
const crypto=require("node:crypto");
const fs=require("node:fs");
const path=require("node:path");
const {execFileSync}=require("node:child_process");
const dotenv=require("dotenv");
const {createAdminAuthStore}=require("../src/adminAuthStore");

async function main() {
  if (process.argv.slice(2).some(arg=>arg!=="--reset")) throw new Error("Only --reset is supported; pass the setup code on stdin.");
  const reset=process.argv.includes("--reset");
  const code=fs.readFileSync(0,"utf8").trim();
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(code)) throw new Error("A cryptographically random setup code is required on stdin.");
  const root=path.resolve(__dirname,"../..");
  const envFile=path.join(root,"server/.env");
  execFileSync("/usr/bin/git",["check-ignore","-q","server/.env"],{cwd:root});
  const original=fs.readFileSync(envFile,"utf8");
  const config=dotenv.parse(original);
  const origin=config.ADMIN_ORIGIN || "https://agreeee-api.duckdns.org";
  const url=new URL(origin);
  if (url.origin!==origin || url.protocol!=="https:") throw new Error("ADMIN_ORIGIN must be a single HTTPS origin.");
  const dataDir=config.DATA_DIR ? path.resolve(path.dirname(envFile),config.DATA_DIR) : path.join(path.dirname(envFile),"data");
  const store=createAdminAuthStore(path.join(dataDir,"admin-auth.db"));
  try {
    if (store.count() && !reset) throw new Error("Passkeys already exist. Recovery requires explicit --reset after stopping the API service.");
    const stamp=new Date().toISOString().replace(/[:.]/g,"-");
    const backup=path.join(path.dirname(envFile),`.env.before-admin-mfa-${stamp}`);
    execFileSync("/usr/bin/git",["check-ignore","-q",path.relative(root,backup)],{cwd:root});
    fs.copyFileSync(envFile,backup,fs.constants.COPYFILE_EXCL);fs.chmodSync(backup,0o600);
    if (reset) {
      const dbBackup=path.join(dataDir,`admin-auth-before-reset-${stamp}.db`);
      await store.backup(dbBackup);fs.chmodSync(dbBackup,0o600);
    }
    let updated=original;
    const set=(name,value)=>{
      const pattern=new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=.*$`,"gm");
      const matches=updated.match(pattern) || [];
      if (matches.length>1) throw new Error(`Duplicate setting: ${name}`);
      updated=matches.length ? updated.replace(pattern,`${name}=${value}`) : updated.trimEnd()+`\n${name}=${value}\n`;
    };
    set("SESSION_SECRET",crypto.randomBytes(32).toString("hex"));
    set("ADMIN_ORIGIN",origin);
    set("TURNSTILE_ADMIN_HOSTNAMES",url.hostname);
    const temporary=envFile+`.mfa-${crypto.randomBytes(8).toString("hex")}`;
    const atomicWrite=(text)=>{
      fs.writeFileSync(temporary,text,{flag:"wx",mode:0o600});fs.renameSync(temporary,envFile);
    };
    atomicWrite(updated);
    try { store.beginSetup(crypto.createHash("sha256").update(code).digest("hex"),reset); }
    catch(error) { atomicWrite(original);throw error; }
    console.log(JSON.stringify({ok:true,sessionSecretRotated:true,passkeysReset:reset,origin,setupExpiresInMinutes:30}));
  } finally {store.close();}
}
main().catch(error=>{console.error("MFA setup failed:",error.message);process.exitCode=1;});
