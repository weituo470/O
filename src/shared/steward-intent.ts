/** Classification is not permission to send, change rules, or act on a window. */
export type StewardIntent=
  |{kind:'chat'}
  |{kind:'broadcast';body:string}
  |{kind:'contact';tool:'codex'|'grokbot'|'dsh';body:string}
  |{kind:'desktop';app:string;goal:string}
  |{kind:'clarify';question:string};
