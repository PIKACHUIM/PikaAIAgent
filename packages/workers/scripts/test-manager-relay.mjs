// Run with Node 24 and Go on PATH. No deployment, persistent DB or user tokens.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
const wrangler = createRequire(require.resolve('wrangler/package.json'));
const { Miniflare, convertV4MiniflareOptions = x=>x } = wrangler('miniflare');
const { build } = wrangler('esbuild');
const account = randomUUID();
const { outputFiles } = await build({
  stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),contents:`
    export {RemoteRelay} from './services/remote-relay';
    export default { async fetch(r, env) {
      const u=new URL(r.url);
      if (u.pathname.startsWith('/api/remote/v1/socket/')) return env.REMOTE_RELAY.getByName(u.pathname.split('/').pop()).fetch(r);
      if (u.pathname==='/api/auth/signin' && r.method==='POST' && (await r.json()).password===env.ACCOUNT) return Response.json({access_token:env.ACCOUNT});
      if (r.headers.get('authorization')==='Bearer '+env.ACCOUNT) {
        if (u.pathname==='/api/user/me') return Response.json({user:{email:'fixture@example.test'}});
        if (u.pathname==='/api/user/models') return Response.json({models:[]});
        if (u.pathname==='/api/remote/v1/devices') return Response.json({devices:[]});
      }
      const id=u.pathname.split('/').at(-2);
      if (!id || r.method!=='POST' || !u.pathname.endsWith('/connection-tickets')) return new Response(null,{status:404});
      const token=r.headers.get('authorization');
      const role=token==='Bearer '+env.ACCOUNT?'client':token==='Bearer '+env.ACCOUNT+'-node'?'node':null;
      if (!role) return new Response(null,{status:401});
      const issued=await env.REMOTE_RELAY.getByName(id).issueTicket(role,id);
      return Response.json({...issued,socket_url:'ws://'+u.host+'/api/remote/v1/socket/'+id},{status:201});
    }};`},bundle:true,write:false,format:'esm',external:['cloudflare:workers'],platform:'browser',target:'es2022'
});
// Build the UI test dependencies before starting the bounded live WebSocket exchange.
const ui = spawn('go', ['test', '-run', '^TestRootShowsNativeSignIn$', '-count=1', '.'], {
  stdio: 'inherit', cwd: fileURLToPath(new URL('../../../apps/console-nsgo/', import.meta.url)),
});
const [uiCode] = await once(ui, 'exit');
if (uiCode !== 0) throw new Error(`NSGo preflight exited ${uiCode}`);
const mf = new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:0,compatibilityDate:'2025-06-01',modules:true,script:outputFiles[0].text,bindings:{ACCOUNT:account},durableObjects:{REMOTE_RELAY:{className:'RemoteRelay',useSQLite:true}}}));
try {
 const origin = (await mf.ready).origin;
 const child = spawn('go',['test','./cmd/sahayi-node','-count=1','-run','^TestManagerWorkerRoundTrip$','-v','-timeout=45s'],{stdio:'inherit',cwd:fileURLToPath(new URL('../../golang/',import.meta.url)),env:{...process.env,SAHAYI_TEST_MANAGER_WORKER:origin,SAHAYI_TEST_MANAGER_OWNER:account}});
 const [code]=await once(child,'exit');if(code!==0) throw new Error(`Worker integration test exited ${code}`);
} finally {await mf.dispose()}
