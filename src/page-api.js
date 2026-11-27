// This function is serialized by chrome.scripting; it must have no module dependencies.
export async function hapPageOperation(request) {
  const fail = message => ({ok: false, error: message});
  try {
    if (location.origin !== request.origin || !/^\/workflowedit\/[a-f\d]{24}(?:\/|$)/i.test(location.pathname)) {
      return fail('页面已切换，请在目标 HAP 流程设计器重新连接。');
    }
    if (request.editorProcessId && location.pathname.split('/')[2] !== request.editorProcessId) {
      return fail('流程页面已切换，请重新读取。');
    }
    const routes = {
      process: ['process/getProcessById', 'processgetProcessById', 'GET'],
      structure: ['flowNode/get', 'flowNodeget', 'GET'],
      detail: ['flowNode/getNodeDetail', 'flowNodegetNodeDetail', 'GET'],
      add: ['flowNode/add', 'flowNodeadd', 'POST'],
      save: ['flowNode/saveNode', 'flowNodesaveNode', 'POST'],
    };
    const route = routes[request.action];
    if (request.action !== 'probe' && !route) return fail('不允许的工作流操作。');
    if (route?.[2] === 'POST' && request.confirmation !== 'WRITE_ORIGINAL') return fail('请先在插件中确认写入。');
    if (typeof mdyAPI !== 'function') return fail('当前 HAP 设计器尚未加载或版本不兼容，请刷新页面后重试。');
    const base = (typeof __api_server__ !== 'undefined' && __api_server__?.workflow)
      || (typeof md !== 'undefined' && md?.global?.Config?.WorkFlowUrl);
    if (typeof base !== 'string' || !base) return fail('当前 HAP 版本未提供兼容的工作流接口地址。');
    const server = new URL(base, `${location.origin}/`);
    if (!['http:', 'https:'].includes(server.protocol) || server.username || server.password || server.search || server.hash) {
      return fail('HAP 工作流接口地址无效。');
    }
    if (request.action === 'probe') return {ok: true, data: {origin: location.origin, serverOrigin: server.origin}};
    if (!/^[a-f\d]{24}$/i.test(request.processId || '')) return fail('流程 ID 格式不正确。');
    const args = request.action === 'process' ? {id: request.processId} : {
      ...(request.payload || {}),
      processId: request.processId,
    };
    if (request.action === 'detail' && !/^[a-f\d]{24}$/i.test(args.nodeId || '')) return fail('节点 ID 格式不正确。');
    const url = `${server.href.replace(/\/$/, '')}/${route[0]}`;
    const options = {
      silent: true,
      ajaxOptions: {url, type: route[2], cache: false, dataType: 'json', contentType: 'application/json', timeout: 30000},
    };
    let timer;
    try {
      const data = await Promise.race([
        Promise.resolve(mdyAPI('Workflow', route[1], route[2] === 'POST' ? JSON.stringify(args) : args, options)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('HAP 请求超时；写入请求结果未知时请先刷新核对，勿重复提交。')), 35000);
        }),
      ]);
      if (data === false || data == null || data?.error || data?.exception) {
        return fail(data?.error?.message || data?.error || data?.exception?.message || 'HAP 拒绝了请求，请确认登录状态与流程编辑权限。');
      }
      // mdyAPI handles the site's authentication; no credentials cross the extension boundary.
      return {ok: true, data: JSON.parse(JSON.stringify(data))};
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    const status = error?.status || error?.statusCode;
    if (status === 401 || status === 403 || /login|登录|unauthorized/i.test(error?.message || '')) {
      return fail('登录已失效或没有编辑权限，请在 HAP 页面登录后重新连接。');
    }
    return fail(String(error?.message || 'HAP 请求失败，请检查网络和当前页面的登录状态。'));
  }
}
