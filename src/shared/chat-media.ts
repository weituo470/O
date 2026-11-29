export const CHAT_FILES_MAX=4;
export const CHAT_IMAGE_MAX=6*1024*1024;
export const CHAT_IMAGES_TOTAL=16*1024*1024;
export const CHAT_TEXT_MAX=24*1024;
export const CHAT_TEXT_TOTAL=32*1024;
export type ChatAttachment={
  name:string;kind:'image';png:string;preview?:string;
}|{name:string;kind:'text';text:string};
export type ChatAttachmentPreview={name:string;kind:'image'|'text';preview?:string};
