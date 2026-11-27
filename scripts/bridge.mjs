import http from 'node:http';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {decodeCliOutput, extractJsonPayload, publicProfiles, validateProcessId, workflowCliArgs} from '../src/bridge.js';
import {innerId, typeOf} from '../src/graph.js';
import {buildNodeAddArgs, buildNodeSaveArgs, extractNodeId, validateWriteRequest} from '../src/write-executor.js';

const execFileAsync = promisify(execFile);
const host = '127.0.0.1';
const port = Number(process.env.MINGDAO_FLOW_BRIDGE_PORT || 43127);
const hapBin = process.env.HAP_BIN || 'hap';
const maxFlows = 30;

function corsHeaders(origin = '') {
  const allowed = origin.startsWith('chrome-extension://') || origin.startsWith('http://localhost:');
  return {
    'Access-Control-Allow-Origin': allowed ? origin : '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  };
}

function send(response, status, payload, origin) {
  response.writeHead(status, corsHeaders(origin));
  response.end(JSON.stringify(payload));
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 12 * 1024 * 1024) throw new Error('写入请求过大。');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function runCli(args) {
  try {
    const result = await execFileAsync(hapBin, args, {
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 20 * 1024 * 1024,
      encoding: 'buffer',
    });
    return {
      stdout: decodeCliOutput(result.stdout),
      stderr: decodeCliOutput(result.stderr),
    };
  } catch (error) {
    const output = [decodeCliOutput(error.stdout), decodeCliOutput(error.stderr)].filter(Boolean).join('\n');
    throw new Error(output || `CLI 执行失败：${error.message}`);
  }
}

async function readProfiles() {
  const {stdout, stderr} = await runCli(['auth', 'accounts', '--json']);
  return publicProfiles(extractJsonPayload([stdout, stderr].filter(Boolean).join('\n')));
}

async function readFlow(profile, processId) {
  const {stdout, stderr} = await runCli(workflowCliArgs(profile, processId));
  return extractJsonPayload([stdout, stderr].filter(Boolean).join('\n'));
}

async function readBundle(profile, parentId) {
  const flows = [];
  const warnings = [];
  const queue = [parentId];
  const seen = new Set();
  while (queue.length && flows.length < maxFlows) {
    const processId = queue.shift();
    if (seen.has(processId)) continue;
    seen.add(processId);
    try {
      const flow = await readFlow(profile, processId);
      flows.push(flow);
      for (const node of Object.values(flow.flowNodeMap || {})) {
        const childId = innerId(node);
        if (childId && validateProcessId(childId) && !seen.has(childId)) queue.push(childId);
      }
    } catch (error) {
      warnings.push({processId, message: error.message});
    }
  }
  if (!flows.length) throw new Error(warnings[0]?.message || '没有读取到流程配置。');
  if (queue.length) warnings.push({message: `超过 ${maxFlows} 条流程，已停止继续读取。`});
  return {parentId, processes: flows, warnings};
}

async function writeOriginalFlow(profile, plan, confirmation) {
  validateWriteRequest(plan, confirmation);
  const backupDir = path.join(process.cwd(), '.bridge-backups');
  await mkdir(backupDir, {recursive: true});
  const backupPath = path.join(backupDir, `${plan.parentId}-${Date.now()}.json`);
  const before = await readFlow(profile, plan.parentId);
  await writeFile(backupPath, `${JSON.stringify(before, null, 2)}\n`, 'utf8');
  const mapping = {};
  const created = [];
  let afterId = plan.insertion.targetId;
  try {
    for (const node of plan.insertedNodes) {
      const addResult = extractJsonPayload((await runCli(buildNodeAddArgs(profile, plan.parentId, node, afterId))).stdout);
      const realId = extractNodeId(addResult);
      if (!realId) throw new Error(`创建节点“${node.name}”后没有得到真实节点 ID。`);
      mapping[node.previewId] = realId;
      const saveArgs = buildNodeSaveArgs(profile, plan.parentId, realId, node, mapping);
      await runCli(saveArgs);
      created.push({previewId: node.previewId, realId, name: node.name});
      afterId = realId;
    }
    const after = await readFlow(profile, plan.parentId);
    const flowNodes = after.flowNodeMap || {};
    const target = flowNodes[plan.insertion.targetId];
    if (!target || target.nextId !== created[0]?.realId) throw new Error('回读校验失败：目标节点没有连接到新节点。');
    for (let index = 0; index < created.length - 1; index += 1) {
      const current = flowNodes[created[index].realId];
      if (!current || current.nextId !== created[index + 1].realId) throw new Error('回读校验失败：新节点链连接不完整。');
    }
    return {ok: true, backupPath, created, verification: {parentId: plan.parentId, targetId: plan.insertion.targetId, continuation: flowNodes[created.at(-1).realId]?.nextId || ''}};
  } catch (error) {
    error.created = created;
    error.backupPath = backupPath;
    throw error;
  }
}

async function handle(request, response) {
  const requestOrigin = String(request.headers.origin || '');
  if (request.method === 'OPTIONS') {
    response.writeHead(204, corsHeaders(requestOrigin));
    response.end();
    return;
  }
  const url = new URL(request.url || '/', `http://${host}:${port}`);
  if (request.method === 'POST' && url.pathname === '/write') {
    try {
      const body = await readBody(request);
      if (!body?.profile || !body?.plan) return send(response, 400, {ok: false, error: '写入请求缺少 profile 或 plan。'}, requestOrigin);
      const result = await writeOriginalFlow(body.profile, body.plan, body.confirmation);
      return send(response, 200, result, requestOrigin);
    } catch (error) {
      return send(response, 502, {ok: false, error: error.message, created: error.created || [], backupPath: error.backupPath || ''}, requestOrigin);
    }
  }
  if (request.method !== 'GET') return send(response, 405, {error: '只允许 GET 或确认后的 POST 写入请求。'}, requestOrigin);
  if (url.pathname === '/health') {
    try {
      const profiles = await readProfiles();
      return send(response, 200, {ok: true, profiles}, requestOrigin);
    } catch (error) {
      return send(response, 503, {ok: false, error: error.message}, requestOrigin);
    }
  }
  if (url.pathname === '/workflow') {
    const processId = url.searchParams.get('processId') || '';
    const profile = url.searchParams.get('profile') || '';
    if (!validateProcessId(processId)) return send(response, 400, {error: '流程 ID 格式不正确。'}, requestOrigin);
    try {
      const bundle = await readBundle(profile, processId);
      return send(response, 200, {ok: true, profile, bundle}, requestOrigin);
    } catch (error) {
      return send(response, 502, {ok: false, error: error.message}, requestOrigin);
    }
  }
  return send(response, 404, {error: '未找到只读桥接接口。'}, requestOrigin);
}

const server = http.createServer((request, response) => {
  handle(request, response).catch(error => send(response, 500, {error: error.message}, String(request.headers.origin || '')));
});
server.listen(port, host, () => console.log(`HAP confirmation bridge listening on http://${host}:${port}`));
