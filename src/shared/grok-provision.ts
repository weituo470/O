export type GrokSetupOp='status'|'draft'|'retry';
export type GrokSetupView={state:'missing'|'present'|'waiting'|'blocked';note:string};
// Only a direct command selects this flow. It previews a local action, never
// sends the chat or a user-supplied prompt to an outside application.
export function grokSetupIntent(value:string){
  const s=value.trim().replace(/[\s，。！!]/gu,'');
  return /^(?:请|帮我|请帮我|让O总管|请让O总管)?(?:在)?(?:Grok(?:Bot)?(?:里|中)?(?:创建|建立|新建)(?:一个)?(?:名为|叫作|叫)?(?:私人)?META(?:的?Bot)?|(?:创建|建立|新建)(?:一个)?Grok(?:Bot)?(?:的)?(?:私人)?META(?:的?Bot)?)$/iu.test(s);
}
