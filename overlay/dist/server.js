import {mediaSchema,runMedia,mediaStatus,mediaWebFetchArgs} from './media-inspect.mjs';
import {budgetSchema,runBudgetStatus} from './research-budget.mjs';
import {archiveSchemas,archiveToolNames,runArchiveTool,archiveStatus,tryArchiveFallback} from './web-archive-server.mjs';
import {multiSearchSchema,runMultiSearch,searchStatus} from './multi-search-server.mjs';
import {efficientSchema,runEfficient,efficientStatus} from './efficient-read-server.mjs';
import {evidenceExcerpt} from './evidence-excerpt.mjs';
import {closeCloud} from './cloud-dispatch.mjs';
import {refreshAdaptive,adaptiveStatus} from './adaptive-concurrency.mjs';
import {parsedPublicStatus,publicUrl,publicResearch} from './research-public.bundle.mjs';
import {createLease,trackLease,expired,IDLE_MS,MAX_SESSIONS} from './session-lifetime.mjs';
const dexterSchema=null,dexterHandle=async()=>({isError:true,content:[{type:'text',text:'Optional dexter visual module is disabled in self-hosted default build.'}]});
import {hwSchemas,runHardware,tabMetricsSchema,readTabMetrics} from './hardware-monitor.mjs';
const nttSchemas=[],runNtt=async()=>({isError:true,content:[{type:'text',text:'Optional NTT property module is disabled in self-hosted default build.'}]});
import {audioSchema,runAudio} from "./audio-codec.mjs";
import { tryPublicYouTube, tryPublicYouTubeCaptions, fetchYouTubePublic, youtubeVideoId, youtubeCacheStatus, appendYouTubeSnapshot } from './youtube-comments.mjs';
import { tryPublicNews } from './research-public-adapter.mjs';
/**
 * Vibe MCP Server - Main Server
 *
 * MCP server that bridges AI clients with the Vibe browser extension.
 */
import { randomUUID, createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
const requestContext = new AsyncLocalStorage();
const EXTRACT_MODES = ['article','links','images','tables','headings','search','metadata','media','frames','text'];
const EXTRACT_MODE_SET = new Set(EXTRACT_MODES);
const RESEARCH_PROFILE_TOOLS = new Set([
    'list_pages','web_fetch','get_yt_captions','take_snapshot',
    'research_efficient_read','research_multi_search','research_batch_fetch','research_batch_snapshot','research_extract_batch',
    'research_article','research_links','research_images','research_tables','research_headings','research_search','research_metadata','research_media','research_frames','research_text',
    'research_media_inspect','research_status','research_mcp_status','research_budget_status','research_archive_lookup','research_archive_read','research_archive_diff','research_archive_local'
]);
const CORE_PROFILE_TOOLS = new Set([
    ...RESEARCH_PROFILE_TOOLS,
    'new_page','close_page','navigate_page','switch_to_page','click','fill','fill_form','type_text','press_key','hover','scroll_page',
    'wait_for','wait_for_url','wait_for_network_idle','wait_for_condition',
    'take_screenshot','list_network_requests','list_console_messages','research_capture','research_paginate'
]);
const TOOL_PROFILES = { full: null, core: CORE_PROFILE_TOOLS, research: RESEARCH_PROFILE_TOOLS };
function resolveProfile(req) {
    const hdr = String(req.headers?.['x-vibe-profile'] ?? '').trim().toLowerCase();
    if (hdr && Object.hasOwn(TOOL_PROFILES, hdr)) return hdr;
    try {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1');
        const q = String(u.searchParams.get('profile') ?? '').trim().toLowerCase();
        if (q && Object.hasOwn(TOOL_PROFILES, q)) return q;
    } catch {}
    return 'full';
}
import { recoverWebFetch } from './web-fetch-recovery.js';
import { openLinkNewTabIfRequested } from './newtab-recovery.js';
import { McpHistoryRecovery } from './history-recovery.js';
import { evaluateSafeCondition } from './condition-recovery.js';
import { FrameRecovery, schemas as frameSchemas } from './frame-recovery.js';
import { batchSchemas, runResearchBatch } from './research-batch.js';
import {actionSequenceSchema,scheduleActionSequence} from './action-sequence.mjs';
import { tabScheduler } from './tab-scheduler.mjs';
import { tabLedger } from './tab-ledger.mjs';
import { verifyLocalBearer, localAuthStatus } from './local-auth.mjs';
import {maintenanceSchema,runMaintenance,isInternalMaintenance,maintenanceStatus} from './maintenance-local.mjs';
import {transferStatus,browserFetchGate,runtimeStatus} from './transfer-efficiency.mjs';
import {pinnedAgents} from './pinned-agent-pool.mjs';
import {publicCache} from './public-revalidation.mjs';
import {htmlParsePool} from './html-parser-pool.mjs';
const callBounded=(connection,name,args,timeout)=>normalizeToolName(name)==='web_fetch'?browserFetchGate.run(Date.now()+timeout,left=>connection.callTool(name,args,left)):connection.callTool(name,args,timeout);
import {withResponseSchema,prepareResponseArgs,shapeResponse} from './response-shaping.mjs';
import {withImageSchema,prepareImage,runImageCapture} from './image-pipeline.mjs';
import {withMhtmlSchema,runMhtml} from './mhtml-archive.mjs';
import {publicArchiveSchema,runPublicArchive} from './mhtml-public-local.mjs';
import {authSchemas,runAuth,annotateAuth} from './auth-recovery.mjs';
const statusSchema={name:'research_mcp_status',description:'Read sanitized local MCP connectivity, tool counts and tab scheduler status. No URLs, credentials, sessions or browser content.',inputSchema:{type:'object',properties:{}}};
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, isInitializeRequest, ListToolsRequestSchema, } from '@modelcontextprotocol/sdk/types.js';
import { ExtensionConnection, redactRemoteTarget } from './connection.js';
import { ChromeUseConnection } from './chrome-use-connection.js';
import { DEFAULT_HTTP_PATH, DEFAULT_HTTP_PORT, DEFAULT_WS_PORT, } from './types.js';
import { getPackageVersion } from './version.js';
import { annotateTool } from './tool-annotations.js';
const SERVER_NAME = 'vibebrowser-mcp';
const SERVER_VERSION = getPackageVersion();
const STARTUP_TOOLS_REFRESH_TIMEOUT_MS = 4_000;
/**
 * Hard ceiling for how long a single `tools/list` request may block while waiting
 * for the extension's tools to arrive. Kept well under typical MCP client startup
 * budgets (Codex/OpenCode use 10s) so a slow or empty extension state can never
 * blow the client timeout — late-arriving tools are pushed via the
 * `notifications/tools/list_changed` capability instead. See #14.
 */
const STARTUP_TOOLS_LIST_BUDGET_MS = 3_000;
/**
 * Timeout for tool execution via the relay/extension pipeline.
 * Page-interacting tools can take up to ~40s (CDP execution + post-action
 * stabilization + page content extraction) and the relay adds forwarding
 * latency.  120s provides headroom for heavy pages while still failing
 * promptly on genuine hangs.
 */
const CALL_TOOL_TIMEOUT_MS = 120_000;
const PERF_REV = '2026-12-15-efficient-r28-dot';
// Counts and tools/list must share the exact same inputs. Do not publish
// internal maintenance names or count hidden extension tools as available.
function catalogSources(connection){
 const raw=connection.getTools();
 const extension=raw.filter(t=>!isInternalMaintenance(t.name)&&t.name!=="auth_extension_probe"&&t.name!=="frame_native_op");
 const local=[...frameSchemas,...batchSchemas,...authSchemas,publicArchiveSchema,maintenanceSchema,statusSchema,budgetSchema,...archiveSchemas,actionSequenceSchema,...hwSchemas,tabMetricsSchema,dexterSchema,efficientSchema,mediaSchema,multiSearchSchema];
 const main=[SET_REMOTE_TOOL,...extension,...local],ntt=nttSchemas;
 const totalTools=main.length+ntt.length;
 return {main,ntt,counts:{rawExtensionTools:raw.length,extensionTools:extension.length,localTools:totalTools-extension.length,totalTools}};
}
// end catalogSources
const METADATA_ONLY = new Set(['list_pages','web_fetch','list_network_requests','get_network_request','list_console_messages','take_screenshot','take_snapshot','wait_for','wait_for_url','wait_for_condition','wait_for_network_idle','close_page']);
function toolTimeout(name,args){
 const n=normalizeToolName(name);
 if(n==='list_pages')return 5000;
 if(n==='web_fetch')return 25000;
 if(['list_network_requests','list_console_messages','get_network_request'].includes(n))return 10000;
 // Preserve headroom for browser writes and the extension's progress mechanism.
 return CALL_TOOL_TIMEOUT_MS;
}
export const SET_REMOTE_TOOL = {
    name: 'set_remote',
    description: 'Set the remote relay target for this MCP server. If browser tools are missing, call set_remote first to connect to a Vibe relay using the MCP connector URL from extension Settings, a bare extension UUID, or a ws(s) relay URL. The UUID is the sole bearer credential for the relay session.',
    inputSchema: {
        type: 'object',
        properties: {
            url: {
                type: 'string',
                description: 'Remote target: the MCP connector URL from the Vibe extension (https://relay.api.vibebrowser.app/mcp/<extension-uuid>), a bare extension UUID, or a ws(s) relay URL. Call set_remote first when browser tools are unavailable.',
            },
        },
        required: ['url'],
    },
};
/**
 * Vibe MCP Server
 *
 * Exposes Vibe browser tools to MCP clients via stdio or streamable HTTP transport.
 */
export class VibeMcpServer {
    connection;
    config;
    navigationHistory = new McpHistoryRecovery();
    sessions = new Map();
    sessionLeases = new WeakMap();
    sessionSweepTimer = null;
    initializing = 0;
    expiredSessions = 0;
    catalogCaches = new Map();
    invalidateCatalogCache() {
        for (const c of this.catalogCaches.values()) c.key = null;
    }
    getOrBuildCatalog(profile = 'full') {
        const activeProfile = Object.hasOwn(TOOL_PROFILES, profile) ? profile : 'full';
        const allowSet = TOOL_PROFILES[activeProfile];
        const rawTools = this.connection.getTools();
        const key = activeProfile + '|' + rawTools.length + ':' + rawTools.map((t) => t.name).join(',');
        let entry = this.catalogCaches.get(activeProfile);
        if (!entry) {
            entry = { key: null, tools: null, rev: null, bytes: 0, hits: 0, misses: 0 };
            this.catalogCaches.set(activeProfile, entry);
        }
        if (entry.key === key && entry.tools) {
            entry.hits++;
            return { entry, profile: activeProfile, ttlMs: rawTools.length > 0 ? 300000 : 5000 };
        }
        const catalog = catalogSources(this.connection);
        let combined = [
            ...catalog.main.map((tool) => annotateTool(optimizeToolSchema(enhanceYouTubeTool(audioSchema(withMhtmlSchema(withImageSchema(withResponseSchema(tool)))))))),
            ...catalog.ntt.map((tool) => optimizeToolSchema(tool)),
        ];
        if (allowSet) combined = combined.filter((t) => allowSet.has(normalizeToolName(t.name)));
        // Deterministic code-point order maximizes upstream Prompt Caching hit rate
        combined.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        const serialized = JSON.stringify(combined);
        entry.key = key;
        entry.tools = combined;
        entry.rev = createHash('sha256').update(serialized).digest('hex').slice(0, 12);
        entry.bytes = Buffer.byteLength(serialized, 'utf8');
        entry.misses++;
        return { entry, profile: activeProfile, ttlMs: rawTools.length > 0 ? 300000 : 5000 };
    }
    async sweepIdleSessions() {
        for(const session of this.sessions.values()){
            if(!expired(session.lease))continue;
            session.lease.closing=true;
            try{await session.transport.close();this.expiredSessions++;}catch{session.lease.closing=false;}
        }
    }
    sessionStatus(){
        return {total:this.sessions.size,active:[...this.sessions.values()].filter(s=>s.lease?.active>0).length,initializing:this.initializing,expired:this.expiredSessions,idleMs:IDLE_MS,maxSessions:MAX_SESSIONS};
    }
    stdioServer = null;
    httpApp = null;
    httpServer = null;
    shutdownStarted = false;
    constructor(config = {}) {
        this.config = {
            port: config.port ?? DEFAULT_WS_PORT,
            host: config.host ?? '127.0.0.1',
            debug: config.debug ?? false,
            devtools: config.devtools ?? false,
            transport: config.transport ?? 'stdio',
            httpPort: config.httpPort ?? DEFAULT_HTTP_PORT,
            httpPath: normalizeHttpPath(config.httpPath ?? DEFAULT_HTTP_PATH),
            allowedHosts: config.allowedHosts,
            remoteUuid: config.remoteUuid,
            sessionId: config.sessionId,
            remoteRelayUrl: config.remoteRelayUrl,
        };
        if (this.config.devtools) {
            this.connection = new ChromeUseConnection(this.config.debug);
        }
        else {
            const remoteConfig = this.config.remoteUuid
                ? { uuid: this.config.remoteUuid, relayUrl: this.config.remoteRelayUrl }
                : undefined;
            this.connection = new ExtensionConnection(this.config.port, this.config.debug, remoteConfig, this.config.remoteUuid ? undefined : { sessionId: this.config.sessionId });
        }
        this.setupConnectionEvents();
    }
    /**
     * Start the MCP server
     */
    async start() {
        try {
            await this.connection.start();
        }
        catch (error) {
            if (!this.config.remoteUuid && !this.config.devtools) {
                const message = error instanceof Error ? error.message : String(error);
                this.log(`Local extension startup failed; continuing without tools: ${message}`);
                console.error(`[${SERVER_NAME}] Warning: local extension startup failed; continuing without tools: ${message}`);
            }
            else {
                throw error;
            }
        }
        if (this.config.devtools) {
            if (this.connection instanceof ChromeUseConnection && this.connection.isAvailable()) {
                this.log('Connected to Chrome via DevTools Protocol (chrome-use backend)');
            }
            else {
                this.log('chrome-use DevTools backend unavailable; server started without tools');
            }
        }
        else if (this.config.remoteUuid) {
            this.log('Connected to configured remote relay target');
        }
        else {
            this.log(`Waiting for Vibe extension connection on port ${this.config.port}...`);
        }
        if (this.config.transport === 'http') {
            await this.startHttpServer();
        }
        else {
            await this.startStdioServer();
        }
        tabLedger.startSweep({
            isConnected: () => this.connection.isConnected(),
            callTool: (toolName, toolArgs, timeout) => tabScheduler.run(toolName, toolArgs, () => callBounded(this.connection, toolName, toolArgs, timeout ?? 5000)),
        });
        this.registerProcessHandlers();
    }
    /**
     * Shutdown the server
     */
    async stop() {
        clearInterval(this.sessionSweepTimer);
        if (this.httpServer) {
            await new Promise((resolve, reject) => {
                this.httpServer.close((error) => {
                    if (error) {
                        reject(error);
                        return;
                    }
                    resolve();
                });
            });
            this.httpServer = null;
            this.httpApp = null;
        }
        for (const [sessionId, session] of this.sessions) {
            try {
                await session.transport.close();
            }
            catch {
                // ignore shutdown cleanup errors
            }
            try {
                await session.server.close();
            }
            catch {
                // ignore shutdown cleanup errors
            }
            this.sessions.delete(sessionId);
        }
        if (this.stdioServer) {
            try {
                await this.stdioServer.close();
            }
            catch {
                // ignore shutdown cleanup errors
            }
            this.stdioServer = null;
        }
        closeCloud();
        htmlParsePool.close();
        publicCache.close();
        pinnedAgents.close();
        await this.connection.stop();
    }
    /**
     * Return the configured MCP endpoint URL in HTTP mode.
     */
    getHttpUrl() {
        if (this.config.transport !== 'http') {
            return null;
        }
        const host = this.config.host.includes(':') && !this.config.host.startsWith('[')
            ? `[${this.config.host}]`
            : this.config.host;
        return `http://${host}:${this.config.httpPort}${this.config.httpPath}`;
    }
    /**
     * Return the configured transport mode.
     */
    getTransportMode() {
        return this.config.transport;
    }
    /**
     * Set up extension connection events
     */
    setupConnectionEvents() {
        if (this.connection instanceof ChromeUseConnection) {
            this.connection.on('connected', () => {
                this.log('chrome-use DevTools backend connected');
            });
            this.connection.on('unavailable', (reason) => {
                this.log(reason);
                this.notifyToolListChanged();
            });
            this.connection.on('tools_updated', (tools) => {
                this.log(`Received ${tools.length} tools from chrome-use DevTools backend`);
                this.notifyToolListChanged();
            });
            return;
        }
        this.connection.on('connected', () => {
            this.invalidateCatalogCache();
            this.log('Extension connected');
        });
        this.connection.on('disconnected', () => {
            this.invalidateCatalogCache();
            this.log('Extension disconnected');
            this.notifyToolListChanged();
        });
        this.connection.on('tools_updated', (tools) => {
            this.invalidateCatalogCache();
            this.log(`Received ${tools.length} tools from extension`);
            this.notifyToolListChanged();
        });
        this.connection.on('extension_disconnected', () => {
            this.invalidateCatalogCache();
            this.log('Extension disconnected from relay');
            this.notifyToolListChanged();
        });
    }
    /**
     * Create a configured MCP server instance.
     */
    createProtocolServer() {
        const frameRecovery = (this.sharedFrameRecovery ??= new FrameRecovery());
        const server = new Server({
            name: SERVER_NAME,
            version: SERVER_VERSION,
        }, {
            capabilities: {
                tools: {
                    listChanged: true,
                },
            },
        });
        server.onclose = () => frameRecovery.prune();
        server.setRequestHandler(ListToolsRequestSchema, async () => {
            if (this.connection.getTools().length === 0) {
                await this.awaitStartupToolsWithinBudget(STARTUP_TOOLS_LIST_BUDGET_MS);
            }
            // Memoized, deterministically sorted, profile-scoped catalog with SEP-2549 cache hints (_meta).
            const store = requestContext.getStore();
            const reqProfile = store?.profile ?? 'full';
            const pre = store?.catalog;
            const { entry, profile, ttlMs } = pre ?? this.getOrBuildCatalog(reqProfile);
            return {
                tools: entry.tools,
                _meta: {
                    ttlMs,
                    cacheScope: 'private',
                    catalogRev: entry.rev,
                    profile,
                    deterministicOrder: true,
                },
            };
        });
        server.setRequestHandler(CallToolRequestSchema, async (request,extra) => {
            const { name, arguments: args } = request.params;
            if(name===actionSequenceSchema.name)return scheduleActionSequence(toRecord(args),this.connection,tabScheduler,extra.signal);
            if(name===multiSearchSchema.name)return tabScheduler.run(name,{},()=>runMultiSearch(toRecord(args),(n,a,t)=>tabScheduler.run(n,a,()=>this.connection.callTool(n,a,t))));
            if(name===mediaSchema.name)return tabScheduler.run(name,{},()=>runMedia(toRecord(args)));
            if(name===efficientSchema.name)return tabScheduler.run(name,toRecord(args),()=>runEfficient(toRecord(args)));
            if(['web_fetch','research_batch_fetch'].includes(normalizeToolName(name)))await refreshAdaptive();
            if(nttSchemas.some(t=>t.name===name))return runNtt(name,toRecord(args),{listPages:()=>this.connection.callTool('list_pages',{},10000)});
            if(name===dexterSchema.name&&["status","unload","warmup"].includes(args?.action))return dexterHandle(toRecord(args));if(name===dexterSchema.name)return tabScheduler.run("virtual_input",toRecord(args),()=>dexterHandle(toRecord(args),async(n,a)=>{
 const tool=this.findToolByName(n);
 if(!tool)throw Error("Missing Vibe tool: "+n);
 const raw=(key,params,t)=>this.connection.callTool(key,params,t);
 if(n==="research_capture")return runImageCapture(tool.name,prepareImage(n,a),raw,tool);
 return raw(tool.name,a,12000);
}));if(name===tabMetricsSchema.name)return tabScheduler.run("evaluate_script",toRecord(args),()=>readTabMetrics(toRecord(args),a=>this.connection.callTool("evaluate_script",a,10000)));
            if(hwSchemas.some(t=>t.name===name))return runHardware(name,toRecord(args),{connected:this.connection.isConnected(),httpSessions:this.sessions.size,scheduler:tabScheduler.status()});
            if(isInternalMaintenance(normalizeToolName(name))||normalizeToolName(name)==="auth_extension_probe"||normalizeToolName(name)==="frame_native_op")return {isError:true,content:[{type:"text",text:"Internal maintenance tool is not directly callable"}]};
            if(name===maintenanceSchema.name){try{const r=await runMaintenance(toRecord(args),{getTools:()=>this.connection.getTools(),isConnected:()=>this.connection.isConnected(),refreshTools:t=>this.connection.refreshTools(t),callTool:(n,a,t)=>this.connection.callTool(n,a,t),notify:()=>this.notifyToolListChanged(),recover:(...a)=>this.connection.recoverMaintenanceSession(...a)},tabScheduler);return {content:[{type:"text",text:JSON.stringify(r)}],isError:r.ok===false};}catch(e){return {isError:true,content:[{type:"text",text:String(e.message)}]};}}
            if(name===statusSchema.name){
                const fullC=this.catalogCaches.get('full')??{hits:0,misses:0,bytes:0,rev:null,tools:null};
                const profiles=Object.fromEntries([...this.catalogCaches].map(([p,c])=>[p,{toolCount:c.tools?.length??0,bytes:c.bytes,rev:c.rev,hits:c.hits,misses:c.misses}]));
                return {content:[{type:"text",text:JSON.stringify({revision:PERF_REV,memory:process.memoryUsage(),runtime:runtimeStatus(),connected:this.connection.isConnected(),httpSessions:this.sessions.size,sessionLifetime:this.sessionStatus(),catalogCache:{hits:fullC.hits,misses:fullC.misses,bytes:fullC.bytes,rev:fullC.rev,toolCount:fullC.tools?.length??0,sorted:true,ttlMs:this.connection.getTools().length>0?300000:5000,availableProfiles:Object.keys(TOOL_PROFILES),profiles},youtubeCache:youtubeCacheStatus(),efficientRead:efficientStatus(),mediaInspect:mediaStatus(),multiSearch:searchStatus(),webArchive:archiveStatus(),adaptive:adaptiveStatus(),parsedPublic:parsedPublicStatus(),transport:this.config.remoteUuid?"remote":this.config.devtools?"devtools":"local",...catalogSources(this.connection).counts,maintenance:maintenanceStatus(),scheduler:tabScheduler.status(),tabLedger:tabLedger.status(),localAuth:localAuthStatus(),transfer:{...transferStatus(),connectionPool:pinnedAgents.status(),revalidation:publicCache.status(),htmlParser:htmlParsePool.status()},debugger:frameRecovery.status(),captureCapabilities:{nativeWebp:this.connection.getTools().some(t=>t.name==='take_screenshot'&&t.inputSchema?.properties?.format?.enum?.includes('webp')),nativeMhtml:this.connection.getTools().some(t=>t.name==='research_capture'&&t.inputSchema?.properties?.mode?.enum?.includes('mhtml')),publicArchiveLocal:true}})}]};
            }
            if(name===budgetSchema.name){
                const fullC=this.catalogCaches.get('full')??{rev:null,tools:null};
                return runBudgetStatus(toRecord(args),{revision:PERF_REV,connected:this.connection.isConnected(),totalTools:fullC.tools?.length??0,catalogRev:fullC.rev,localSearchMode:searchStatus().localSearchMode,uptimeSeconds:Math.round(process.uptime())});
            }
            if(archiveToolNames.has(name)){
                const archiveBridge=this.connection.isConnected()?{callTool:(n,a,t)=>callBounded(this.connection,n,a,t??15000)}:null;
                return runArchiveTool(name,toRecord(args),archiveBridge);
            }
            return tabScheduler.run(normalizeToolName(name),toRecord(args),async()=>{
            // Handle set_remote FIRST — it's a meta-tool not in connection's tool list
            if (normalizeToolName(name) === SET_REMOTE_TOOL.name) {
                try {
                    return await this.handleSetRemoteTool(toRecord(args));
                }
                catch (error) {
                    const rawMessage = error instanceof Error ? error.message : String(error);
                    const target = typeof args?.url === 'string' ? args.url : undefined;
                    const message = redactRemoteTarget(rawMessage, target);
                    return {
                        content: [{ type: 'text', text: `Error: ${message}` }],
                        isError: true,
                    };
                }
            }
            try {
                // Validate tool exists before forwarding to extension
                if(authSchemas.some(t=>t.name===normalizeToolName(name)))return await runAuth(normalizeToolName(name),toRecord(args),{callTool:(n,a,t)=>this.connection.callTool(n,a,t)},frameRecovery);
                if(name===publicArchiveSchema.name)return await runPublicArchive(toRecord(args));
                const availableTools = this.connection.getTools();
                let matchedTool = this.findToolByName(name);
                if(normalizeToolName(name)==='research_capture'&&args?.mode==='mhtml'&&!matchedTool?.inputSchema?.properties?.mode?.enum?.includes('mhtml')){try{await this.connection.refreshTools(2500);matchedTool=this.findToolByName(name);}catch{}}
                if (!matchedTool && availableTools.length > 0 && ![...frameSchemas, ...batchSchemas].some(t => normalizeToolName(t.name) === normalizeToolName(name))) {
                    const toolNames = availableTools.map(t => t.name);
                    return {
                        content: [{ type: 'text', text: `Error: Tool '${name}' does not exist. Available tools: ${toolNames.join(', ')}` }],
                        isError: true,
                    };
                }
                if(normalizeToolName(name)==='virtual_audio'&&matchedTool)return await runAudio(toRecord(args),a=>this.connection.callTool(matchedTool.name,a,45000));
                if(normalizeToolName(name)==='research_capture'&&args?.mode==='mhtml'){return await runMhtml(toRecord(args),{callTool:(n,a,t)=>this.connection.callTool(n,a,t),findTool:n=>this.findToolByName(n)},frameRecovery,matchedTool);}
                const imagePlan=prepareImage(name,toRecord(args));
                if(imagePlan)return await runImageCapture(matchedTool?.name??name,imagePlan,(n,a,t)=>this.connection.callTool(n,a,t),matchedTool);
                if(normalizeToolName(name)==='web_fetch'&&args?.extract==='vibe:multi_search'&&!args?.pageStateFormat){
                    let u;try{u=new URL(args.url)}catch{}
                    if(!u||u.origin!=='https://www.google.com'||u.pathname!=='/search'||u.hash||[...u.searchParams.keys()].some(k=>k!=='q')||u.searchParams.getAll('q').length!==1)return {isError:true,content:[{type:'text',text:'INVALID_MULTI_SEARCH_URL'}]};
                    // Current request owns the web_fetch lane; all internal tab operations are separately scheduled.
                    return runMultiSearch({queries:[u.searchParams.get('q')]},(n,a,t)=>tabScheduler.run(n,a,()=>this.connection.callTool(n,a,t)));
                }
                const directMedia=normalizeToolName(name)==='web_fetch'?mediaWebFetchArgs(toRecord(args)):null;
                if(directMedia){
                    if(directMedia.mode!=='header')return runMedia(directMedia);
                    const p=await publicResearch({url:directMedia.url},{media:true,timeoutMs:12000});
                    if(p.ok&&p.method==='media_metadata')return {content:[{type:'text',text:JSON.stringify({url:p.final_url,quality:'metadata_only',media:p.media})}]};
                    if(!p.ok)return {content:[{type:'text',text:'Public media read: '+String(p.errorCode??'MEDIA_READ_FAILED')}],isError:true};
                    return {content:[{type:'text',text:'Fetched '+p.final_url+'\n\n'+String(p.text??'').slice(0,12000)}],isError:false};
                }
                // Existing OAuth web_fetch contract: explicit public PDF paths use the same bounded parser.
                if(normalizeToolName(name)==='web_fetch'&&publicUrl(args?.url)&&/\.pdf$/i.test(new URL(args.url).pathname)&&!args?.pageStateFormat){
                    const p=await publicResearch({url:args.url},{media:true,timeoutMs:20000});
                    if(!p.ok)return {content:[{type:'text',text:'Public PDF read: '+String(p.errorCode??'PDF_READ_FAILED')}],isError:true};
                    if(p.method==='pdf_text'||p.method==='pdf_ocr'){
                        const body=String(p.text??'');let start=0;
                        if(typeof args.extract==='string'&&args.extract.trim()){const at=body.toLowerCase().indexOf(args.extract.toLowerCase().trim());if(at>=0)start=Math.max(0,at-500);}
                        const text=body.slice(start,start+12000);
                        return {content:[{type:'text',text:'Fetched '+p.final_url+' ('+(p.method==='pdf_ocr'?'PDF sampled OCR':'PDF text')+'; '+p.pages.scanned+'/'+p.pages.total+' pages inspected)\n\n'+text}],isError:false};
                    }
                    if(p.method==='pinned_http'&&p.text)return {content:[{type:'text',text:'Fetched '+p.final_url+'\n\n'+String(p.text).slice(0,12000)}],isError:false};
                    return {content:[{type:'text',text:'Public PDF URL returned a different media type'}],isError:true};
                }
                const publicYouTubeResult = await tryPublicYouTube(name, toRecord(args));
                if (publicYouTubeResult !== null) return publicYouTubeResult;
                if (normalizeToolName(name) === 'get_yt_captions' && youtubeVideoId(args?.url)) {
                    return await tryPublicYouTubeCaptions(args.url, toRecord(args));
                }
                const publicNewsResult = await tryPublicNews(name, toRecord(args));
                if (publicNewsResult !== null) return publicNewsResult;
                let webFetchPublicResult = null;
                if (normalizeToolName(name) === 'web_fetch' && !args?.pageStateFormat && publicUrl(args?.url) && typeof args?.extract === 'string' && args.extract.trim() && args.extract !== 'vibe:multi_search' && !youtubeVideoId(args.url)) {
                    const q = args.extract.trim();
                    try {
                        const p = await publicResearch({ url: args.url }, { anchors: [q], media: true, timeoutMs: 12000 });
                        webFetchPublicResult = p;
                        if (p.ok && p.method === 'media_metadata') {
                            if (/^image\//i.test(p.media?.mime ?? '') && /\b(?:ocr|read text|text recognition)\b|文字認識|OCR|画像内の文字/i.test(q)) {
                                return await runMedia({ url: p.final_url ?? args.url, mode: 'ocr', language: /\bJapanese\b|日本語/i.test(q) ? 'ja' : /\bEnglish\b|英語/i.test(q) ? 'en' : 'auto', maxChars: 6000 });
                            }
                            return { content: [{ type: 'text', text: JSON.stringify({ url: p.final_url ?? args.url, quality: 'metadata_only', media: p.media, note: 'Use research_media_inspect(mode="ocr") to extract text from images.' }) }], isError: false };
                        }
                        if (p.ok && p.text?.trim()) {
                            const src = (p.alternate_text && !p.text.toLowerCase().includes(q.toLowerCase()) && p.alternate_text.toLowerCase().includes(q.toLowerCase())) ? p.alternate_text : p.text;
                            const low = src.toLowerCase(), ql = q.toLowerCase();
                            const positions = [];
                            let at = 0;
                            while (positions.length < 6 && (at = low.indexOf(ql, at)) >= 0) { positions.push(at); at += Math.max(1, ql.length); }
                            let start = 0, body = '', extractMode = 'literal';
                            let bm25Info = null;
                            if (positions.length) {
                                const head = src.slice(Math.max(0, positions[0] - 500), positions[0]);
                                const br = Math.max(head.lastIndexOf('\n#'), head.lastIndexOf('\n\n'));
                                start = Math.max(0, positions[0] - 500) + (br >= 0 ? br + 1 : 0);
                                body = src.slice(start, start + 12000);
                            } else if (src.length > 12000) {
                                const ev = evidenceExcerpt(src, [], q, 12000);
                                if (ev?.coverage?.matched > 0 && ev.text) {
                                    body = ev.text;
                                    extractMode = ev.coverage.method || 'bm25_lexical_evidence_v2';
                                    bm25Info = { matchedTerms: ev.coverage.matched, totalTerms: ev.coverage.terms, passages: ev.coverage.passages };
                                } else {
                                    body = src.slice(0, 12000);
                                }
                            } else {
                                body = src;
                            }
                            const meta = { sourceChars: src.length, offset: start, returnedChars: body.length, truncated: extractMode === 'literal' ? (start + body.length < src.length || start > 0) : body.length < src.length, ...(extractMode === 'literal' ? { nextOffset: start + body.length < src.length ? start + body.length : null } : {}), extractMode, extractMatched: positions.length > 0 || !!bm25Info, ...(positions.length ? { matchOffsets: positions } : {}), ...(bm25Info ? bm25Info : {}) };
                            return { content: [{ type: 'text', text: 'Fetched ' + (p.final_url ?? args.url) + ' (article HTTP extract)\n\n' + body + '\n\n[Research metadata] ' + JSON.stringify(meta) }], isError: false };
                        }
                    } catch {}
                }
                if (normalizeToolName(name) === 'web_fetch' && args?.archiveFallback === true && !args?.pageStateFormat && publicUrl(args?.url) && !youtubeVideoId(args.url)) {
                    try {
                        const p = webFetchPublicResult ?? await publicResearch({ url: args.url }, { timeoutMs: 10000 });
                        if (!p.ok || !p.text?.trim()) {
                            const ar = await tryArchiveFallback(args.url, { providers: 'fast', maxChars: 12000, query: typeof args?.extract === 'string' ? args.extract.trim() : undefined });
                            if (ar) {
                                const meta = { archivedFallback: { used: true, provider: ar.capture.provider, timestamp: ar.capture.isoDate || ar.capture.timestamp, replayUrl: ar.capture.replayUrl, originalError: p?.errorCode || 'FETCH_FAILED', originalStatus: p?.status ?? null }, sourceChars: ar.sourceChars, returnedChars: ar.returnedChars, truncated: ar.truncated };
                                return { content: [{ type: 'text', text: `Fetched ${ar.capture.replayUrl} (web archive fallback for ${args.url})\n\n${ar.text}\n\n[Archive fallback metadata] ${JSON.stringify(meta)}` }], isError: false };
                            }
                        }
                    } catch {}
                }
                const response = prepareResponseArgs(name,toRecord(args));
                const preparedArgs = response.mode==='minimal'?response.args:this.withDefaultPageStateFormat(name,response.args);
                const executionTimeout = toolTimeout(name, preparedArgs);
                const bridge = {
                    callTool: async (toolName, toolArgs, timeout) => { const started=performance.now(); const limit=Math.max(1,Math.floor(timeout??executionTimeout)); const special=await tryPublicYouTube(toolName,toolArgs,{signal:AbortSignal.timeout(Math.min(15000,limit))}); if(special!==null)return special; const remaining=Math.floor(limit-(performance.now()-started)); if(remaining<=0)throw Error('Read deadline reached'); return callBounded(this.connection,toolName,toolArgs,remaining); },
                    findTool: (toolName) => this.findToolByName(toolName),
                    timeoutMs: executionTimeout,
                };
                const batchResult = await runResearchBatch(name, preparedArgs, bridge);
                if (batchResult !== null) return batchResult;
                const frameResult = await frameRecovery.before(name, preparedArgs, bridge);
                if (frameResult !== null) return frameResult;
                await this.navigationHistory.before(name, preparedArgs, bridge);
                const safeConditionResult = await evaluateSafeCondition(name, preparedArgs, bridge);
                const newTabResult = await openLinkNewTabIfRequested(name, preparedArgs, bridge);
                let result = safeConditionResult ?? newTabResult;
                if (result === null && normalizeToolName(name) === 'research_extract_batch' && Array.isArray(preparedArgs.modes) && preparedArgs.modes.length > 0) {
                    const uniqueModes = [...new Set(preparedArgs.modes.map(m => String(m ?? '').trim().toLowerCase()).filter(Boolean))];
                    if (uniqueModes.length < 1 || uniqueModes.length > 6 || uniqueModes.some(m => !EXTRACT_MODE_SET.has(m))) {
                        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'Invalid modes; expected 1-6 unique values from ' + EXTRACT_MODES.join('|') }) }] };
                    }
                    const { modes: _drop, ...baseArgs } = preparedArgs;
                    const started = Date.now(), deadline = started + 25000;
                    const merged = {};
                    let anyOk = false, partial = false;
                    let timedOut = false;
                    for (const m of uniqueModes) {
                        if (timedOut) { merged[m] = { ok: false, error: 'Skipped after prior mode timeout' }; partial = true; continue; }
                        const left = deadline - Date.now();
                        if (left < 500) { merged[m] = { ok: false, error: 'Multi-mode deadline reached' }; partial = true; continue; }
                        try {
                            const r = await callBounded(this.connection, matchedTool?.name ?? name, { ...baseArgs, mode: m }, Math.min(8000, left));
                            const raw = (r?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');
                            let data = raw;
                            try { data = JSON.parse(raw); } catch {}
                            if (r?.isError) {
                                merged[m] = { ok: false, error: String(raw).slice(0, 300) };
                                partial = true;
                                if (/timed out|timeout|did not complete/i.test(raw)) timedOut = true;
                            }
                            else { merged[m] = { ok: true, data }; anyOk = true; }
                        } catch (err) {
                            const msg = String(err?.message ?? err).slice(0, 200);
                            merged[m] = { ok: false, error: msg };
                            partial = true;
                            if (/timed out|timeout|did not complete/i.test(msg)) timedOut = true;
                        }
                    }
                    if (!anyOk && timedOut && Array.isArray(baseArgs.tabIds) && baseArgs.tabIds.length === 1) {
                        const fallbackUrl = await lookupTabUrl(this.connection, baseArgs.tabIds[0]);
                        if (youtubeVideoId(fallbackUrl)) {
                            try {
                                const yt = await fetchYouTubePublic(fallbackUrl, undefined, { timeoutMs: 12000, timestamps: true });
                                return { isError: false, content: [{ type: 'text', text: JSON.stringify({ mode: 'multi', backend: 'youtube_public_fallback', tabIds: baseArgs.tabIds, modes: uniqueModes, elapsedMs: Date.now() - started, partial: false, url: yt.url, video: yt.video, storyboardUrl: yt.storyboardUrl, chapters: yt.chapters, captionStatus: yt.captionStatus, captionLanguage: yt.captionLanguage, transcriptSegments: yt.transcriptSegments, commentStatus: yt.commentStatus, commentCount: yt.commentCount, text: yt.efficientText.slice(0, baseArgs.maxChars ?? 12000) }) }] };
                            } catch {}
                        }
                    }
                    return { isError: !anyOk, content: [{ type: 'text', text: JSON.stringify({ mode: 'multi', tabIds: baseArgs.tabIds, modes: uniqueModes, elapsedMs: Date.now() - started, partial, results: merged }) }] };
                }
                if (result === null) {
                    const isYtCaptions = normalizeToolName(name) === 'get_yt_captions';
                    const ytTabId = isYtCaptions ? firstNumber(preparedArgs, ['tabId', 'pageId']) : undefined;
                    try {
                        result = await callBounded(this.connection,matchedTool?.name ?? name,preparedArgs,isYtCaptions ? Math.min(executionTimeout, 10000) : executionTimeout);
                    }
                    catch (error) {
                        if (isYtCaptions && ytTabId !== undefined) {
                            const fallbackUrl = await lookupTabUrl(this.connection, ytTabId);
                            const ytFallback = fallbackUrl ? await tryPublicYouTubeCaptions(fallbackUrl, preparedArgs) : null;
                            if (ytFallback && !ytFallback.isError) return ytFallback;
                        }
                        if (normalizeToolName(name) === 'navigate_page' && ['back', 'forward'].includes(preparedArgs.type)) {
                            result = { content: [{ type: 'text', text: String(error?.message ?? error) }], isError: true };
                        }
                        else if (frameRecovery.available() && ['take_snapshot', 'wait_for'].includes(normalizeToolName(name))) {
                            result = { content: [{ type: 'text', text: String(error?.message ?? error) }], isError: true };
                        }
                        else throw error;
                    }
                    if (isYtCaptions && result?.isError && ytTabId !== undefined) {
                        const fallbackUrl = await lookupTabUrl(this.connection, ytTabId);
                        const ytFallback = fallbackUrl ? await tryPublicYouTubeCaptions(fallbackUrl, preparedArgs) : null;
                        if (ytFallback && !ytFallback.isError) return ytFallback;
                    }
                }
                const navigated = await this.navigationHistory.after(name, preparedArgs, result, bridge);
                const recovered = await recoverWebFetch(name, preparedArgs, navigated, bridge);
                const framed = await frameRecovery.after(name, preparedArgs, response.mode==='minimal'?recovered:await this.withFallbackPageContent(name, preparedArgs, recovered), bridge);
                const enriched = response.mode==='minimal'?framed:await appendYouTubeSnapshot(name, preparedArgs, framed);
                const shaped = shapeResponse(name,response.mode,annotateAuth(name,preparedArgs,enriched));
                try { tabLedger.observeToolCall(normalizeToolName(name), preparedArgs, shaped); } catch {}
                return {
                    content: shaped.content,
                    isError: shaped.isError,
                };
            }
            catch (error) {
                const rawMessage = error instanceof Error ? error.message : String(error);
                const message = this.connection instanceof ExtensionConnection
                    ? this.connection.redactErrorMessage(rawMessage)
                    : rawMessage;
                return {
                    content: [{ type: 'text', text: `Error: ${message}` }],
                    isError: true,
                };
            }
            }).catch(error=>({content:[{type:"text",text:"Error: "+String(error.message??error)}],isError:true}));
        });
        return server;
    }
    async handleSetRemoteTool(args) {
        if (!(this.connection instanceof ExtensionConnection)) {
            return {
                content: [{ type: 'text', text: 'Error: set_remote is not supported when using the chrome-use DevTools backend' }],
                isError: true,
            };
        }
        if (typeof args.url !== 'string' || args.url.trim().length === 0) {
            return {
                content: [{ type: 'text', text: 'Error: set_remote requires a non-empty string url' }],
                isError: true,
            };
        }
        await this.connection.setRemoteUrl(args.url.trim());
        this.notifyToolListChanged();
        return {
            content: [{
                    type: 'text',
                    text: JSON.stringify({
                        ok: true,
                        mode: 'remote',
                        target: '[redacted]',
                    }),
                }],
        };
    }
    withDefaultPageStateFormat(name, args) {
        if(normalizeToolName(name).startsWith("research_")||METADATA_ONLY.has(normalizeToolName(name))||normalizeToolName(name)==="media_control"||normalizeToolName(name)==="get_yt_captions")return args;
        const tool = this.findToolByName(name);
        if (!tool) {
            return args;
        }
        if (args.pageStateFormat !== undefined || args.page_state_format !== undefined) {
            return args;
        }
        const properties = tool.inputSchema.properties ?? {};
        if (Object.prototype.hasOwnProperty.call(properties, 'pageStateFormat')) {
            return { ...args, pageStateFormat: 'markdown' };
        }
        if (Object.prototype.hasOwnProperty.call(properties, 'page_state_format')) {
            return { ...args, page_state_format: 'markdown' };
        }
        return args;
    }
    async withFallbackPageContent(name, args, result) {
        if (result.isError) {
            return result;
        }
        if (!shouldFallbackToSnapshot(name)) {
            return result;
        }
        if (!hasExplicitPageContext(args) || shouldNeverFallbackToSnapshot(name)) {
            return result;
        }
        const primaryText = firstToolText(result);
        if (looksLikePageContentText(primaryText)) {
            return result;
        }
        const snapshotText = await this.takeMarkdownSnapshot(extractPageId(args, result));
        if (!snapshotText) {
            return result;
        }
        return {
            ...result,
            content: [
                { type: 'text', text: snapshotText },
                ...result.content,
            ],
        };
    }
    async takeMarkdownSnapshot(pageId) {
        if (this.connection.getTools().length === 0) {
            try {
                await this.connection.refreshTools(STARTUP_TOOLS_REFRESH_TIMEOUT_MS);
            }
            catch {
                // ignore and continue with cached tools
            }
        }
        const snapshotTool = this.findToolByName('take_snapshot');
        if (!snapshotTool) {
            return undefined;
        }
        const callArgs = {};
        const properties = snapshotTool.inputSchema.properties ?? {};
        if (typeof pageId === 'number' && Number.isFinite(pageId)) {
            if (Object.prototype.hasOwnProperty.call(properties, 'pageId')) {
                callArgs.pageId = pageId;
            }
            else if (Object.prototype.hasOwnProperty.call(properties, 'tabId')) {
                callArgs.tabId = pageId;
            }
        }
        if (Object.prototype.hasOwnProperty.call(properties, 'format')) {
            callArgs.format = 'markdown';
        }
        else if (Object.prototype.hasOwnProperty.call(properties, 'pageStateFormat')) {
            callArgs.pageStateFormat = 'markdown';
        }
        else if (Object.prototype.hasOwnProperty.call(properties, 'page_state_format')) {
            callArgs.page_state_format = 'markdown';
        }
        try {
            const snapshot = await this.connection.callTool(snapshotTool.name, callArgs, STARTUP_TOOLS_REFRESH_TIMEOUT_MS);
            const text = firstToolText(snapshot);
            return text || undefined;
        }
        catch {
            return undefined;
        }
    }
    findToolByName(name) {
        const needle = normalizeToolName(name);
        return this.connection.getTools().find((tool) => normalizeToolName(tool.name) === needle);
    }
    /**
     * Start stdio MCP transport.
     */
    async startStdioServer() {
        const server = this.createProtocolServer();
        const transport = new StdioServerTransport();
        await server.connect(transport);
        this.stdioServer = server;
        this.log('MCP server started on stdio');
    }
    /**
     * Start streamable HTTP MCP transport.
     */
    async startHttpServer() {
        this.httpApp = createMcpExpressApp({
            host: this.config.host,
            allowedHosts: this.config.allowedHosts,
        });
        const healthHandler = (_req, res) => {
            res.statusCode = 200;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({
                name: SERVER_NAME,
                version: SERVER_VERSION,
                revision: PERF_REV,
                transport: 'http',
                mcpPath: this.config.httpPath,
                extensionConnected: this.connection instanceof ChromeUseConnection
                    ? this.connection.isAvailable()
                    : this.connection.isExtensionConnected(),
                cachedTools: this.connection.getTools().length,
                selectedSession:this.connection.getSelectedSessionId?.()??null,maintenanceBusy:maintenanceStatus().busy,maintenanceAgeMs:maintenanceStatus().busy?Date.now()-maintenanceStatus().busySince:0,
            }));
        };
        this.httpApp.get('/health', healthHandler);
        this.httpApp.get('/', healthHandler);
        this.httpApp.post(this.config.httpPath, async (req, res) => {
            await this.handleHttpRequest(req, res, req.body);
        });
        this.httpApp.get(this.config.httpPath, async (req, res) => {
            await this.handleHttpRequest(req, res);
        });
        this.httpApp.delete(this.config.httpPath, async (req, res) => {
            await this.handleHttpRequest(req, res);
        });
        this.httpServer = await new Promise((resolve, reject) => {
            const server = this.httpApp.listen(this.config.httpPort, this.config.host, () => resolve(server));
            server.once('error', reject);
        });
        this.sessionSweepTimer=setInterval(()=>void this.sweepIdleSessions().catch(()=>{}),60000);
        this.sessionSweepTimer.unref?.();
        this.log(`MCP server started on ${this.getHttpUrl()}`);
    }
    /**
     * Handle a streamable HTTP request.
     */
    async handleHttpRequest(req, res, parsedBody) {
        const auth = verifyLocalBearer(req.headers?.authorization);
        if (!auth.ok) {
            res.setHeader('WWW-Authenticate', 'Bearer realm="vibe-mcp"');
            writeJsonRpcError(res, 401, 'Unauthorized: valid Bearer token required');
            return;
        }
        let done,initializing=false;
        try {
            if(!getSessionId(req)&&req.method==='POST'&&parsedBody&&isInitializeRequest(parsedBody)){
                if(this.sessions.size+this.initializing>=MAX_SESSIONS)await this.sweepIdleSessions();
                if(this.sessions.size+this.initializing>=MAX_SESSIONS){writeJsonRpcError(res,503,'MCP session capacity reached');return;}
                initializing=true;this.initializing++;
            }
            const transport = await this.resolveHttpTransport(req, res, parsedBody);
            if (!transport) {
                return;
            }
            const profile = resolveProfile(req);
            const firstMsg = Array.isArray(parsedBody) ? parsedBody[0] : parsedBody;
            let preCatalog;
            if (firstMsg && typeof firstMsg === 'object' && typeof firstMsg.method === 'string') {
                res.setHeader('Mcp-Method', firstMsg.method.slice(0, 64));
                if (firstMsg.method === 'tools/call' && typeof firstMsg.params?.name === 'string') {
                    res.setHeader('Mcp-Name', firstMsg.params.name.slice(0, 80));
                }
                if (firstMsg.method === 'tools/list') {
                    preCatalog = this.getOrBuildCatalog(profile);
                    res.setHeader('X-Vibe-Profile', profile);
                    res.setHeader('X-Vibe-Catalog-Rev', preCatalog.entry.rev ?? 'unknown');
                    res.setHeader('X-Vibe-Cache-Scope', 'private');
                    res.setHeader('X-Vibe-Catalog-Ttl-Ms', String(preCatalog.ttlMs));
                }
            }
            done=trackLease(this.sessionLeases.get(transport),res);
            await requestContext.run({ profile, catalog: preCatalog }, () => transport.handleRequest(req, res, parsedBody));
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.log(`Error handling HTTP MCP request: ${message}`);
            if (!res.headersSent) {
                res.statusCode = 500;
                res.setHeader('content-type', 'application/json');
                res.end(JSON.stringify({
                    jsonrpc: '2.0',
                    error: {
                        code: -32603,
                        message: 'Internal server error',
                    },
                    id: null,
                }));
            }
        } finally {done?.();if(initializing)this.initializing--;}
    }
    /**
     * Resolve or create the HTTP session transport for a request.
     */
    async resolveHttpTransport(req, res, parsedBody) {
        const sessionId = getSessionId(req);
        if (sessionId) {
            const existing = this.sessions.get(sessionId);
            if (!existing||existing.lease?.closing) {
                writeJsonRpcError(res, 404, 'Session not found');
                return null;
            }
            return existing.transport;
        }
        if (req.method === 'POST' && parsedBody && isInitializeRequest(parsedBody)) {
            const session = await this.createHttpSession();
            return session.transport;
        }
        writeJsonRpcError(res, 400, 'Bad Request: No valid session ID provided');
        return null;
    }
    /**
     * Create a new streamable HTTP session.
     */
    async createHttpSession() {
        const server = this.createProtocolServer();
        const lease=createLease();
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (sessionId) => {
                this.sessions.set(sessionId, { server, transport, lease });
                this.log(`HTTP session initialized: ${sessionId}`);
            },
        });
        transport.onclose = () => {
            const sessionId = transport.sessionId;
            if (sessionId) {
                this.sessions.delete(sessionId);
                this.log(`HTTP session closed: ${sessionId}`);
            }
            // Do not call server.close() here: server.close() closes the transport,
            // which re-enters transport.onclose() and can recurse until stack overflow.
        };
        transport.onerror = (error) => {
            const sessionId = transport.sessionId ?? 'unknown';
            this.log(`HTTP transport error (${sessionId}): ${error.message}`);
        };
        this.sessionLeases.set(transport,lease);
        await server.connect(transport);
        return { server, transport };
    }
    /**
     * Notify all connected transports that the tool list changed.
     */
    notifyToolListChanged() {
        if (this.stdioServer) {
            this.sendToolListChanged(this.stdioServer);
        }
        for (const { server } of this.sessions.values()) {
            this.sendToolListChanged(server);
        }
    }
    sendToolListChanged(server) {
        if (!server.transport) {
            return;
        }
        server.sendToolListChanged().catch((error) => {
            const message = error instanceof Error ? error.message : String(error);
            this.log(`Failed to send tools/list_changed: ${message}`);
        });
    }
    /**
     * Try to populate the tool cache for an empty startup state, but never block the
     * `tools/list` response past `budgetMs`. A bounded refresh runs first, then (for
     * the extension backend) we wait out only the budget that remains. Whatever is
     * cached at the deadline is returned; tools that arrive later are pushed to the
     * client via `notifications/tools/list_changed`. This is the #14 hardening: the
     * handler latency is capped regardless of relay/extension startup state, so it
     * cannot exceed a client's tools/list startup timeout.
     */
    async awaitStartupToolsWithinBudget(budgetMs) {
        const deadline = Date.now() + budgetMs;
        try {
            await this.connection.refreshTools(Math.max(0, deadline - Date.now()));
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.log(`tools/list refresh failed: ${message}`);
        }
        if (this.connection.getTools().length === 0 && this.connection instanceof ExtensionConnection) {
            const remaining = deadline - Date.now();
            if (remaining > 0) {
                await this.connection.waitForToolsUpdate(remaining);
            }
        }
    }
    /**
     * Handle process termination.
     */
    registerProcessHandlers() {
        const onSignal = () => {
            void this.shutdown();
        };
        process.on('SIGINT', onSignal);
        process.on('SIGTERM', onSignal);
        if (this.config.transport === 'stdio') {
            process.stdin.on('close', onSignal);
        }
    }
    async shutdown() {
        if (this.shutdownStarted) {
            return;
        }
        this.shutdownStarted = true;
        this.log('Shutting down...');
        try {
            await this.stop();
        }
        catch {
            // ignore shutdown errors
        }
        process.exit(0);
    }
    /**
     * Log message if debug is enabled
     */
    log(message) {
        if (this.config.debug) {
            console.error(`[${SERVER_NAME}] ${message}`);
        }
    }
}
/**
 * Create and start the MCP server
 */
export async function createServer(config) {
    const server = new VibeMcpServer(config);
    await server.start();
    return server;
}
function toRecord(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    return { ...value };
}
const COMPACT_DESCRIPTIONS = {
    web_fetch: 'Fast HTTP reader (1-2s, no render; prefer over navigate_page). extract jumps to article matches (no sidebar); OCR works on HTTPS images incl. ?name=orig. YouTube returns meta, comments, chapters, [MM:SS] transcript & storyboard in ONE call. Returns: text + metadata footer.',
    get_yt_captions: 'Extract YouTube manual/auto captions. Pass url directly (no tab) or tabId (auto-falls back to public InnerTube captions on timeout). Returns: header + transcript ([MM:SS] if timestamps=true) | error JSON {ok:false,captionStatus,tracks}.',
    research_efficient_read: 'Read 1-12 public URLs anonymously in one call (HTML, PDF, media MIME, YouTube full bundle). Use offset & matchMode=section|slice to paginate/read long docs losslessly; returns anchorPositions & nextOffset when truncated. Returns: JSON {route,inputCount,results:[...]}.',
    research_multi_search: 'Search 1-2 queries across up to 4 public engines in owned background tabs; deduplicates, queues concurrent calls & caches clean results (60s). Brave URLs verified anonymously. Returns: JSON {version,elapsedMs,cacheStatus?,queries:[{query,engines,results}]}.',
    research_batch_fetch: 'Fetch 1-6 public HTTP(S) URLs (browser=HTTP, pinned=DNS-pinned HTTP, rendered=temp background tabs closed after snapshot). Never retry denied access with rendered. Returns: JSON {mode,elapsedMs,results:[{target,ok,text?,truncated?,finalUrl?,error?,elapsedMs}]}.',
    research_batch_snapshot: 'Snapshot 1-6 existing tabs without navigation or clicks. Returns: JSON {mode,elapsedMs,results:[{target,ok,text?,truncated?,error?,elapsedMs}]}.',
    research_extract_batch: 'Read up to 6 existing tabs in one call; pass optional modes[] (1-6) to bundle metadata/media/text/links/etc. in ONE permission call. Returns: JSON {mode?,results}.',
    take_snapshot: 'Page snapshot (default markdown; format=accessibility_tree|aria). Usually auto-appended after actions. Options: compact, maxDepth, scopeSelector, changedOnly. Stale refs error instead of clicking wrong elements. Returns: snapshot text + uid refs.',
    research_action_sequence: 'Bounded same-document sequence on AI-created hidden tab: text/search/textarea fill, <=1 non-submit click last, literal asserts, optional waitForText. No JS/passwords/nav/retry; new UUID per op. Returns: JSON step results.',
    frame_json_capture: 'Capture nonsensitive read-only JSON response on explicit tab (exact path w/o query; op get/list/search/query/find/read). reload=true reloads page. Returns: local record count & field names.',
    auth_ensure: 'Check/recover registered service session via browser (check|assist|resume|native_submit). Never returns passwords. Returns: JSON auth state.',
    research_paginate: 'Bounded same-origin next-page collection on current tab; confirmNavigation required for >1 page. Stops on ambiguity/denial/duplicate/deadline. Returns: separated text or deduplicated links/rows.',
    wait_for_condition: 'Poll JS expression until truthy or timeout (e.g. window.__APP_READY__===true). Returns: status text.',
    virtual_audio: 'Silent audio extraction on AI-created background tab (Opus default; AAC/MP3/FLAC/WAV; analysis default, base64/audio opt-in). Record/stream use already-playing muted Opus only. Returns: JSON metadata (+ audio part if delivery=audio).',
};
function optimizeToolSchema(tool) {
    const n = normalizeToolName(tool.name);
    const nextDesc = COMPACT_DESCRIPTIONS[n] ?? tool.description;
    const origProps = tool.inputSchema?.properties;
    let nextProps = origProps;
    if (origProps && typeof origProps === 'object') {
        const cloneIfNeeded = () => { if (nextProps === origProps) nextProps = { ...origProps }; };
        if (origProps.pageStateFormat?.description && origProps.pageStateFormat.description.length > 80) {
            cloneIfNeeded();
            nextProps.pageStateFormat = { ...origProps.pageStateFormat, description: 'Append state: markdown or accessibility_tree.' };
        }
        if (origProps.responseMode?.description && origProps.responseMode.description.length > 90) {
            cloneIfNeeded();
            nextProps.responseMode = { ...origProps.responseMode, description: 'compact|full|minimal (minimal omits snapshot).' };
        }
        if (origProps.tabId?.description === 'Tab ID (optional - will use active tab if not specified)') {
            cloneIfNeeded();
            nextProps.tabId = { ...origProps.tabId, description: 'Tab ID (defaults active).' };
        }
        if (origProps.uid?.description === 'The uid of an element on the page from the page content snapshot') {
            cloneIfNeeded();
            nextProps.uid = { ...origProps.uid, description: 'Element uid from snapshot.' };
        }
        if (origProps.maxWidth?.description === 'Optional explicit downscale; otherwise native resolution.') {
            cloneIfNeeded();
            nextProps.maxWidth = { ...origProps.maxWidth, description: 'Max width px (optional).' };
        }
        if (origProps.timeout?.description === 'Maximum time to wait in milliseconds (0.5-45 seconds)') {
            cloneIfNeeded();
            nextProps.timeout = { ...origProps.timeout, description: 'Timeout ms (500-45000).' };
        }
        if (n === 'research_capture' && origProps.format?.description?.length > 70) {
            cloneIfNeeded();
            nextProps.format = { ...origProps.format, description: 'webp (Q92)|png|jpeg.' };
        }
    }
    if (nextDesc === tool.description && nextProps === origProps) return tool;
    return {
        ...tool,
        description: nextDesc,
        ...(nextProps !== origProps ? { inputSchema: { ...tool.inputSchema, properties: nextProps } } : {}),
    };
}
function enhanceYouTubeTool(tool) {
    const n = normalizeToolName(tool.name);
    if (n === 'web_fetch') {
        const props = { ...(tool.inputSchema?.properties ?? {}) };
        if (!props.archiveFallback) {
            props.archiveFallback = { type: 'boolean', description: 'If true, automatically fall back to Web Archives (Arquivo/Wayback/CommonCrawl) when a public URL returns 404/410 or fails.' };
        }
        const note = ' For YouTube watch/shorts/live/youtu.be URLs, returns title, channel, duration, views, published date, storyboard URL, chapters, description, timestamped captions/transcript and top comments in ONE call without opening a tab. Set archiveFallback=true to auto-recover dead/404 public URLs from web archives.';
        const desc = String(tool.description ?? '').includes('archiveFallback=true')
            ? tool.description
            : (String(tool.description ?? '').includes('storyboard URL')
                ? String(tool.description ?? '') + ' Set archiveFallback=true to auto-recover dead/404 public URLs from web archives.'
                : String(tool.description ?? '') + note);
        return { ...tool, description: desc, inputSchema: { ...tool.inputSchema, properties: props } };
    }
    if (n === 'get_yt_captions') {
        const props = { ...(tool.inputSchema?.properties ?? {}) };
        if (!props.url) {
            props.url = { type: 'string', description: 'Optional public YouTube URL (no tab needed).' };
        }
        const note = ' Accepts optional url to fetch directly without opening a tab; tabId calls automatically fall back to public InnerTube captions if tab extraction times out.';
        return { ...tool, description: String(tool.description ?? '').includes('automatically fall back') ? tool.description : String(tool.description ?? '') + note, inputSchema: { ...tool.inputSchema, properties: props } };
    }
    if (n === 'research_extract_batch') {
        const props = { ...(tool.inputSchema?.properties ?? {}) };
        if (!props.modes) {
            props.modes = { type: 'array', items: { type: 'string', enum: EXTRACT_MODES }, minItems: 1, maxItems: 6, description: 'Optional 1-6 modes bundled in one call.' };
        }
        return { ...tool, inputSchema: { ...tool.inputSchema, properties: props } };
    }
    return tool;
}
async function lookupTabUrl(connection, tabId) {
    try {
        const pages = await connection.callTool('list_pages', {}, 5000);
        const text = (pages?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');
        const re = new RegExp(`^Page\\s+${Number(tabId)}(?:\\s+\\[ACTIVE\\])?:\\s*.*?-\\s*(https?:\\/\\/\\S+)`, 'm');
        const m = re.exec(text);
        return m?.[1] ?? null;
    } catch { return null; }
}
function normalizeToolName(value) {
    return value.replace(/[-\s]/g, '_').toLowerCase();
}
function hasExplicitPageContext(args) {
    const candidates = [args.pageId, args.tabId, args.page_id, args.tab_id];
    return candidates.some((candidate) => {
        if (typeof candidate === 'number' && Number.isFinite(candidate)) {
            return true;
        }
        if (typeof candidate === 'string') {
            return /^\d+$/.test(candidate.trim());
        }
        return false;
    });
}
function shouldNeverFallbackToSnapshot(name) {
    const normalized = normalizeToolName(name);
    return normalized === 'close_page' || normalized === 'close_tab';
}
function shouldFallbackToSnapshot(name) {
    const normalized = normalizeToolName(name);
    return new Set([
        'open',
        'navigate',
        'new_page',
        'create_new_tab',
        'navigate_page',
        'navigate_to_url',
        'click',
        'fill',
        'fill_form',
        'type_text',
        'press_key',
        'hover',
        'drag',
        'scroll_page',
    ]).has(normalized);
}
function firstToolText(result) {
    const textItem = result.content.find((entry) => entry.type === 'text');
    if (!textItem || !('text' in textItem)) {
        return '';
    }
    return typeof textItem.text === 'string' ? textItem.text : '';
}
function looksLikePageContentText(text) {
    const trimmed = text.trim();
    if (!trimmed) {
        return false;
    }
    if (/Error retrieving page content/i.test(trimmed) || /page content extraction failed/i.test(trimmed)) {
        return false;
    }
    return /Page State Format:/i.test(trimmed)
        || /#\s*(?:Markdown Snapshot|Accessibility Snapshot|HTML Snapshot):/i.test(trimmed)
        || /```(?:markdown|text|html)/i.test(trimmed);
}
function extractPageId(args, result) {
    const direct = firstNumber(args, ['pageId', 'tabId']);
    if (direct !== undefined) {
        return direct;
    }
    const text = firstToolText(result);
    const parsedJson = parseMaybeJsonText(text);
    if (parsedJson && typeof parsedJson === 'object') {
        const parsedId = firstNumber(parsedJson, ['pageId', 'tabId', 'id']);
        if (parsedId !== undefined) {
            return parsedId;
        }
    }
    const createdMatch = /new background page \(ID:\s*(\d+)\)/i.exec(text);
    if (createdMatch) {
        return Number.parseInt(createdMatch[1], 10);
    }
    const tabMatch = /\bTab ID:\s*(\d+)\b/i.exec(text);
    if (tabMatch) {
        return Number.parseInt(tabMatch[1], 10);
    }
    const pageMatch = /\bPage ID:\s*(\d+)\b/i.exec(text);
    if (pageMatch) {
        return Number.parseInt(pageMatch[1], 10);
    }
    return undefined;
}
function parseMaybeJsonText(text) {
    const trimmed = text.trim();
    if (!trimmed) {
        return undefined;
    }
    try {
        return JSON.parse(trimmed);
    }
    catch {
        return undefined;
    }
}
function firstNumber(record, keys) {
    for (const key of keys) {
        const value = record[key];
        if (typeof value === 'number' && Number.isFinite(value)) {
            return value;
        }
    }
    return undefined;
}
function normalizeHttpPath(path) {
    if (!path || path === '/') {
        return DEFAULT_HTTP_PATH;
    }
    return path.startsWith('/') ? path : `/${path}`;
}
function getSessionId(req) {
    const value = req.headers['mcp-session-id'];
    if (Array.isArray(value)) {
        return value[0] ?? null;
    }
    return typeof value === 'string' && value.length > 0 ? value : null;
}
function writeJsonRpcError(res, statusCode, message) {
    res.statusCode = statusCode;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
        jsonrpc: '2.0',
        error: {
            code: -32000,
            message,
        },
        id: null,
    }));
}
//# sourceMappingURL=server.js.map






