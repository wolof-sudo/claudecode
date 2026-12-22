// Minimal stand-in for the Anthropic Messages API, used only by the end-to-end
// tests. It lets the real Claude Code binary (driven by the real Agent SDK) run
// tool calls without network access or credentials.
//
// Triggers in the latest user text:
//   MAKE_FILE  -> Write tool creating notes/hello.txt
//   EDIT_FILE  -> Edit tool changing notes/hello.txt
//   RUN_CMD    -> Bash tool running `echo mock-output`
//   anything else -> plain text answer that echoes the prompt
import http from 'node:http';

const port = Number(process.env.MOCK_PORT || 8787);
const log = [];

function lastUserText(body) {
  const msgs = body.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') return { text: m.content, toolResult: false };
    const tr = m.content.find((c) => c.type === 'tool_result');
    if (tr) return { text: '', toolResult: true, toolContent: JSON.stringify(tr.content), isError: !!tr.is_error };
    const t = m.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    return { text: t, toolResult: false };
  }
  return { text: '', toolResult: false };
}

// All text the model would see (system prompt + every text block), for finding
// paths Claude Code puts into system reminders (e.g. the plan file in plan mode).
function allText(body) {
  const parts = [];
  const sys = body.system;
  if (typeof sys === 'string') parts.push(sys);
  else if (Array.isArray(sys)) for (const b of sys) if (b.text) parts.push(b.text);
  for (const m of body.messages || []) {
    if (typeof m.content === 'string') parts.push(m.content);
    else for (const c of m.content || []) if (c.type === 'text') parts.push(c.text);
  }
  return parts.join('\n');
}

/** The latest real prompt (not a tool result) and how many tool results followed it. */
function lastPrompt(body) {
  const msgs = body.messages || [];
  let results = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role !== 'user') continue;
    if (Array.isArray(m.content) && m.content.some((c) => c.type === 'tool_result')) {
      results++;
      continue;
    }
    const t = typeof m.content === 'string' ? m.content : m.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    return { text: t, results };
  }
  return { text: '', results };
}

function plan(body) {
  const u = lastUserText(body);
  // Plan mode: Claude Code wants the plan in its plan file before ExitPlanMode.
  const lp = lastPrompt(body);
  if (/PLAN_EXIT/.test(lp.text)) {
    const m = /([A-Za-z]:[\\/]|\/)[^\s"'`<>]*?[\\/]plans[\\/][^\s"'`<>]+?\.md/.exec(allText(body));
    if (lp.results === 0 && m) return { kind: 'tool', name: 'Write', input: { file_path: m[0], content: '# Plan\n1. Create notes/plan.txt\n' } };
    if (lp.results === 1 || (lp.results === 0 && !m)) return { kind: 'tool', name: 'ExitPlanMode', input: {} };
  }
  if (u.toolResult) {
    return { kind: 'text', text: u.isError ? `The tool failed or was denied: ${u.toolContent.slice(0, 120)}` : `Done. Tool said: ${u.toolContent.slice(0, 200)}` };
  }
  // Only react to the trigger words in the *real* user prompt (ignore system reminders)
  const t = u.text;
  if (/MAKE_FILE/.test(t)) return { kind: 'tool', name: 'Write', input: { file_path: 'notes/hello.txt', content: 'hello from the agent\n' } };
  if (/EDIT_FILE/.test(t)) return { kind: 'tool', name: 'Edit', input: { file_path: 'notes/hello.txt', old_string: 'hello from the agent', new_string: 'hello, edited by the agent' } };
  // Extra triggers used by tests/audit.e2e.ts
  if (/ENV_CMD/.test(t)) return { kind: 'tool', name: 'Bash', input: { command: 'echo "KEYPREFIX=$(printenv ANTHROPIC_API_KEY | cut -c1-11)"', description: 'Print env' } };
  if (/NODE_CMD/.test(t)) return { kind: 'tool', name: 'Bash', input: { command: 'node -e "console.log(6*7)"', description: 'Run node' } };
  if (/MOVE_CMD/.test(t)) return { kind: 'tool', name: 'Bash', input: { command: 'mv notes/hello.txt notes/moved.txt && echo moved', description: 'Move a file' } };
  if (/DEL_CMD/.test(t)) return { kind: 'tool', name: 'Bash', input: { command: 'rm notes/hello.txt && echo deleted', description: 'Delete a file' } };
  const outside = /OUTSIDE_WRITE (\S+)/.exec(t);
  if (outside) return { kind: 'tool', name: 'Write', input: { file_path: outside[1], content: 'written outside the project\n' } };
  const readAbs = /READ_ABS (\S+)/.exec(t);
  if (readAbs) return { kind: 'tool', name: 'Read', input: { file_path: readAbs[1] } };
  // Extra triggers used by tests/features.e2e.ts
  // RECALL ab+cd: is "abcd" anywhere in what the model gets? (split, so the question itself does not count)
  const recall = /RECALL (\w+)\+(\w+)/.exec(t);
  if (recall) return { kind: 'text', text: `RECALLED=${allText(body).includes(recall[1] + recall[2])}` };
  if (/ASK_Q/.test(t))
    return {
      kind: 'tool',
      name: 'AskUserQuestion',
      input: { questions: [{ question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }] }] },
    };
  // which tools and skills Claude Code offered with this request
  if (/LIST_TOOLS/.test(t)) return { kind: 'text', text: `TOOLS ${(body.tools || []).map((x) => x.name).filter((x) => x === 'Skill' || x.startsWith('mcp__')).join(' ')} ${[...new Set(allText(body).match(/mcp__[A-Za-z0-9_-]+/g) || [])].map((x) => `seen:${x}`).join(' ')}` };
  if (/MCP_CALL/.test(t)) return { kind: 'tool', name: 'mcp__echo__ping', input: {} };
  if (/RUN_CMD/.test(t)) return { kind: 'tool', name: 'Bash', input: { command: 'echo mock-output > notes/cmd.txt && cat notes/cmd.txt', description: 'Write and print a test line' } };
  const echo = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim().slice(-200);
  return { kind: 'text', text: `**Mock reply.** You said: ${echo}\n\n\`\`\`js\nconsole.log("hi");\n\`\`\`` };
}

let n = 0;
function sse(res, ev, data) {
  res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    log.push(`${req.method} ${req.url}`);
    if (req.url === '/__log') {
      res.end(JSON.stringify(log));
      return;
    }
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
      if (req.url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: 10 }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'mock' } }));
      return;
    }
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {}
    const p = plan(body);
    const id = `msg_mock_${++n}`;
    const model = body.model || 'claude-mock';
    const usage = { input_tokens: 12, output_tokens: 8, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    if (!body.stream) {
      const content = p.kind === 'tool' ? [{ type: 'tool_use', id: `toolu_${n}`, name: p.name, input: p.input }] : [{ type: 'text', text: p.text }];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model, content, stop_reason: p.kind === 'tool' ? 'tool_use' : 'end_turn', stop_sequence: null, usage }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    sse(res, 'message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } });
    if (p.kind === 'text') {
      sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      const parts = p.text.match(/.{1,12}/gs) || [''];
      for (const part of parts) sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } });
      sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
      sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } });
    } else {
      sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${n}`, name: p.name, input: {} } });
      sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(p.input) } });
      sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
      sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 20 } });
    }
    sse(res, 'message_stop', { type: 'message_stop' });
    res.end();
  });
});
server.listen(port, '127.0.0.1', () => console.log(`mock anthropic on ${port}`));
