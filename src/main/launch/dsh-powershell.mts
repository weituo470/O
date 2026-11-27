import { dirname, join } from 'node:path';

// PowerShell 7 may export its own module directories to Electron. These
// helpers run Windows PowerShell 5.1 and need that executable's own modules.
// Scope to the child; never change the user's profile or environment.
export function dshPowerShellEnv(ps:string, parent:NodeJS.ProcessEnv):NodeJS.ProcessEnv {
  const env={...parent};
  for(const key of Object.keys(env)) if(key.toLowerCase()==='psmodulepath') delete env[key];
  env.PSModulePath=join(dirname(ps),'Modules');
  return env;
}
