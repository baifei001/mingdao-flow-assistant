export function validateProcessId(value) {
  return /^[a-f\d]{24}$/i.test(String(value || ''));
}

export function profileForOrigin(origin, profiles = []) {
  let target;
  try {
    target = new URL(origin).origin;
  } catch {
    return null;
  }
  for (const profile of profiles) {
    try {
      if (new URL(profile.login_url).origin === target) return profile.name;
    } catch {
      // Ignore malformed local profile metadata.
    }
  }
  return target === 'https://www.mingdao.com' ? 'prod' : null;
}

export function validateProfileName(value) {
  return /^[a-zA-Z\d][a-zA-Z\d._-]{0,63}$/.test(String(value || ''));
}

export function extractJsonPayload(text) {
  const source = String(text || '');
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('CLI 没有返回 JSON。');
  try {
    return JSON.parse(source.slice(start, end + 1));
  } catch (error) {
    throw new Error(`CLI 返回的 JSON 无法解析：${error.message}`);
  }
}

export function decodeCliOutput(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  return new TextDecoder('gb18030').decode(value);
}

export function workflowCliArgs(profile, processId) {
  if (!validateProfileName(profile)) throw new Error('CLI profile 名称不安全。');
  if (!validateProcessId(processId)) throw new Error('流程 ID 格式不正确。');
  return ['--profile', profile, 'workflow', 'get', '--json', processId];
}

export function publicProfiles(payload) {
  return (Array.isArray(payload?.profiles) ? payload.profiles : [])
    .filter(profile => validateProfileName(profile?.name))
    .map(profile => ({
      name: profile.name,
      login_url: String(profile.login_url || ''),
      env: String(profile.env || ''),
      default_org_name: String(profile.default_org_name || ''),
      is_active: profile.is_active === true,
    }));
}

export function friendlyBridgeError(error) {
  const message = String(error?.message || error || '');
  if (/failed to fetch|networkerror|connection refused|拒绝连接/i.test(message)) {
    return '无法连接本地桥接（127.0.0.1:43127）。请先在项目目录运行 npm run bridge。';
  }
  return message || '本地桥接请求失败。';
}
