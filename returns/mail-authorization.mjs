// Sealed Gmail send permission for the site's sender mailboxes.
// Two boxes: 'returns' (returns@sungrown.com, the original) and 'vmi' (vmi@sungrown.com).
// An Admin connects each one once by signing in to that mailbox; the refresh token is stored
// encrypted (AES-GCM with RETURNS_MAIL_KEY) in the configuration table, bound to the mailbox address.
const encode=bytes=>btoa(String.fromCharCode(...bytes));
const decode=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
export const mailboxFor=(env,box='returns')=>box==='vmi'?(env.VMI_MAILBOX||'vmi@sungrown.com').toLowerCase():(env.RETURNS_MAILBOX||'returns@sungrown.com');
export const configKey=box=>box==='vmi'?'google_mail_vmi':'google_mail';
async function key(env){
 if(!/^[a-f0-9]{64}$/.test(env.RETURNS_MAIL_KEY||''))throw Error('Sender encryption is not configured.');
 return crypto.subtle.importKey('raw',Uint8Array.from(env.RETURNS_MAIL_KEY.match(/../g),s=>parseInt(s,16)),{name:'AES-GCM'},false,['encrypt','decrypt']);
}
const aad=(env,box)=>new TextEncoder().encode((box==='vmi'?'sungrown-vmi-mail|':'sungrown-returns-mail|')+mailboxFor(env,box));
export async function sealMailToken(env,refreshToken,box='returns'){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(env,box)},await key(env),new TextEncoder().encode(refreshToken));
 return {iv:encode(iv),ciphertext:encode(new Uint8Array(ciphertext))};
}
export async function openMailToken(env,sealed,box='returns'){
 const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(sealed.iv),additionalData:aad(env,box)},await key(env),decode(sealed.ciphertext));
 return new TextDecoder().decode(clear);
}
export async function mailAuthorization(env,box='returns'){
 const fixed=box==='vmi'?env.VMI_MAIL_REFRESH_TOKEN:env.GOOGLE_MAIL_REFRESH_TOKEN;
 if(fixed)return fixed;
 const row=await env.RETURNS_DB.prepare('SELECT data FROM configuration WHERE key=?').bind(configKey(box)).first();
 if(!row)throw Error(box==='vmi'?'vmi@sungrown.com is not connected yet. An Admin connects it under Accounts.':'Google mail authorization has not been configured.');
 const saved=JSON.parse(row.data);
 if(saved.mailbox!==mailboxFor(env,box))throw Error('Sender mailbox does not match the configured mailbox.');
 return openMailToken(env,saved.sealed,box);
}
export async function mailConnection(env,box='returns'){
 const row=await env.RETURNS_DB.prepare('SELECT data FROM configuration WHERE key=?').bind(configKey(box)).first();
 const info=row?JSON.parse(row.data):null;
 return {mailbox:mailboxFor(env,box),connected:!!info||!!(box==='vmi'?env.VMI_MAIL_REFRESH_TOKEN:env.GOOGLE_MAIL_REFRESH_TOKEN),connectedAt:info?.connectedAt||null,connectedBy:info?.connectedBy||null};
}
