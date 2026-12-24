
// Allow only known public, read-only documentation namespaces. No browser state,
// credentials, arbitrary destinations, query strings or caller-supplied headers.
const rules={
 'www.rfc-editor.org':/^\/rfc\/rfc\d+\.html$/,
 'docs.python.org':/^\/3(?:\.\d+)?\/(?:library|reference|tutorial|howto)\/[A-Za-z0-9_./-]+\.html$/,
 'developer.mozilla.org':/^\/(?:en-US|ja)\/docs\/[A-Za-z0-9_./%+-]+\/?$/,
 'www.w3.org':/^\/TR\/[A-Za-z0-9_./-]+\/?$/,
 'www.kernel.org':/^\/doc\/html\/[A-Za-z0-9_./-]+\/?$/,
 'kubernetes.io':/^\/(?:docs|ja\/docs)\/[A-Za-z0-9_./-]+\/?$/,
 'learn.microsoft.com':/^\/(?:en-us|ja-jp)\/(?:windows|azure|dotnet|powershell|sql|entra)\/[A-Za-z0-9_./-]+\/?$/,
 'webgpufundamentals.org':/^\/webgpu\/lessons\/[A-Za-z0-9_./-]+\.html$/
};
export function cloudAllowed(raw){
 try{if(typeof raw!=='string'||raw.length>2048)return false;const u=new URL(raw);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&raw===u.href&&Object.hasOwn(rules,u.hostname)&&rules[u.hostname].test(u.pathname)&&!/(?:%|\/\/|(?:^|\/)\.\.?\/|(?:^|\/)(?:account|admin|login|signin|oauth|token|private|secret|session|user|profile)(?:\/|$))/i.test(u.pathname)}catch{return false}
}

