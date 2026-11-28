import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const ingest = JSON.parse(read('workflows/ingestion_firewall.json'));
const retrieve = JSON.parse(read('workflows/gated_retrieval.json'));
const groq = JSON.parse(read('workflows/gated_retrieval_groq.json'));
const dataset = JSON.parse(read('data/mock_transcripts.json'));
const node = (workflow, name) => workflow.nodes.find((entry) => entry.name === name);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function run(workflow, name, input = {}, linked = {}) {
  const fn = new AsyncFunction('$json', '$', node(workflow, name).parameters.jsCode);
  return fn.call({ helpers: { getBinaryDataBuffer: async () => Buffer.from(JSON.stringify(input)) } },
    input, (key) => ({ item: { json: linked[key] } }));
}

test('the copied dataset is identical to the original', () => {
  const packaged = readFileSync(new URL('../data/mock_transcripts.json', import.meta.url));
  const original = new URL('../mock_transcripts.json', import.meta.url);
  if (existsSync(original)) assert.deepEqual(packaged, readFileSync(original));
  assert.equal(createHash('sha256').update(packaged).digest('hex'),
    '79d8ae7c4bded00fb269f55b8641c9f7073863107d391baddc1d3e4ebf45af46');
});

test('the sampler keeps every short turn and only the first 40 and last 20 of a long transcript', async () => {
  const base = dataset[0];
  const long = { ...base, id: 'long', transcript: Array.from({ length: 120 }, (_, i) => ({
    ...base.transcript[0], timestamp: String(i),
  })) };
  const result = await run(ingest, 'Bounded Sampler', [...dataset, long]);
  dataset.forEach((session, i) => assert.deepEqual(result[i].json.sample, session.transcript));
  assert.deepEqual(result.at(-1).json.sample.map((turn) => +turn.timestamp),
    Array.from({ length: 60 }, (_, i) => i < 40 ? i : i + 60));
  const overlapping = [39, 40, 41, 55, 59, 60].map((length) => ({
    ...long, id: 'overlap-' + length, transcript: long.transcript.slice(0, length),
  }));
  const bounded = await run(ingest, 'Bounded Sampler', overlapping);
  bounded.forEach((item, index) => assert.deepEqual(item.json.sample, overlapping[index].transcript));
  await assert.rejects(run(ingest, 'Bounded Sampler', [base, base]), /duplicate/);
});

test('strict classification parsing fails closed and Switch checks both fields', async () => {
  const linked = { 'Bounded Sampler': { session_id: 'test' } };
  const parse = (content) => run(ingest, 'Validate Classification', { message: { content } }, linked);
  const coaching = { meeting_type: 'Client Coaching', confidence_score: 0.8, summary: 'Coaching' };
  assert.equal((await parse(JSON.stringify(coaching))).json.reason, 'accepted');
  assert.equal((await parse(JSON.stringify({ ...coaching, confidence_score: 0.79 }))).json.reason,
    'below_confidence_cutoff');
  assert.equal((await parse(JSON.stringify({ ...coaching, meeting_type: 'Sales Discovery' }))).json.reason,
    'meeting_type');
  for (const input of ['malformed', 'null', '[]', JSON.stringify({ ...coaching, extra: true }),
    ...['0.8', -0.01, 1.01].map(confidence_score => JSON.stringify({ ...coaching, confidence_score }))]) {
    assert.equal((await parse(input)).json.reason, 'invalid_classifier_output');
  }
  const gate = node(ingest, 'Coaching Firewall');
  assert.equal(gate.type, 'n8n-nodes-base.switch');
  const rule = gate.parameters.rules.values[0].conditions;
  assert.equal(rule.combinator, 'and');
  assert.equal(rule.conditions[1].rightValue, 0.8);
  assert.equal(ingest.connections['Coaching Firewall'].main[1][0].node, 'Archive Rejection');
  assert.equal(ingest.connections['Archive Rejection'], undefined);
});

test('coach chunks are verbatim 400–700-character spans for both supplied coaching calls', async () => {
  for (const session of dataset.slice(0, 2)) {
    const { json } = await run(ingest, 'Extract Coach Dialogue', session);
    const dialogue = session.transcript.filter((turn) => turn.speaker === 'Dr. Sara Hegy')
      .map((turn) => turn.text.trim()).join('\n\n');
    assert.ok(json.voice_samples.length);
    json.voice_samples.forEach((chunk) => {
      assert.ok(Array.from(chunk).length >= 400 && Array.from(chunk).length <= 700);
      assert.ok(dialogue.includes(chunk));
    });
  }
});

test('voice parsing handles chunk boundaries and short dialogue', async () => {
  for (const length of [0, 399, 400, 699, 700, 701, 799, 800, 1000, 1401, 2500]) {
    const text = 'a'.repeat(length);
    const { json } = await run(ingest, 'Extract Coach Dialogue', {
      participants: [{ name: 'Dr. Sara Hegy', role: 'coach' }],
      transcript: [{ speaker: 'Dr. Sara Hegy', text }],
    });
    assert.equal(json.voice_samples.length > 0, length >= 400);
    for (const chunk of json.voice_samples) assert.ok(chunk.length >= 400 && chunk.length <= 700);
  }
});

test('coach resolution uses speaking participant metadata and fails closed on ambiguity', async () => {
  const session = { ...dataset[0], participants: [
    { name: 'Coach Alex', is_team_member: true }, { name: 'Mark D.', is_team_member: false },
  ], transcript: dataset[0].transcript.map(turn => ({
    ...turn, speaker: turn.speaker === 'Dr. Sara Hegy' ? 'Coach Alex' : turn.speaker,
  })) };
  const [sampled] = await run(ingest, 'Bounded Sampler', [session]);
  const parsed = (await run(ingest, 'Extract Coach Dialogue', sampled.json)).json;
  assert.equal(parsed.coach, 'Coach Alex');
  assert.ok(parsed.voice_samples.length);
  const ambiguous = { ...sampled.json, participants: [
    { name: 'Coach Alex', is_team_member: true }, { name: 'Mark D.', is_team_member: true },
  ] };
  assert.deepEqual((await run(ingest, 'Extract Coach Dialogue', ambiguous)).json.voice_samples, []);
});

test('approved chunks combine both streams and embedding count and shape are checked', async () => {
  const linked = { 'Extract Coach Dialogue': {
    session_id: 'demo', title: 'Demo', coach: 'Dr. Sara Hegy', voice_samples: ['a'.repeat(400)],
    transcript: [{ speaker: 'Dr. Sara Hegy', text: 'Diagnose bandwidth and process design separately.' }],
  } };
  const extraction = { message: { content: JSON.stringify({
    frameworks: [
      { name: 'A', takeaway: 'Diagnose bandwidth and process design separately. Prioritize bandwidth over process design.', use_case: 'C' },
      { name: ' a ', takeaway: 'B', use_case: 'C' },
    ],
  }) } };
  const { json } = await run(ingest, 'Prepare Two Streams', extraction, linked);
  assert.deepEqual(json.chunks.map((chunk) => chunk.stream_type), ['framework', 'voice_sample']);
  assert.match(json.chunks[0].content, /Diagnose bandwidth and process design separately/);
  assert.doesNotMatch(json.chunks[0].content, /Prioritize bandwidth/);
  assert.equal(json.chunks[0].metadata.embedding_text, 'How should I handle this coaching problem: C?');
  assert.equal(json.chunks[0].metadata.embedding_context.length, 2);
  assert.match(json.chunks[0].metadata.embedding_context[0], /Diagnose bandwidth and process design separately/);
  assert.equal(json.chunks[1].metadata.embedding_text, undefined);
  const chunks = { 'Prepare Two Streams': json };
  const vector = Array(1024).fill(0.1);
  const concept = Array(1024).fill(0);
  concept[0] = 1;
  const stored = await run(ingest, 'Attach Embeddings', { embeddings: [vector, concept, vector, vector, vector] }, chunks);
  assert.equal(JSON.parse(stored.json.chunks[0].embedding).length, 1024);
  assert.ok(JSON.parse(stored.json.chunks[0].embedding)[0] > 0.4);
  assert.deepEqual(JSON.parse(stored.json.chunks[1].embedding), vector);
  await assert.rejects(run(ingest, 'Attach Embeddings', { embeddings: [vector] }, chunks), /embedding/);
});

test('greetings take the static branch while a question starting with hi still searches', async () => {
  const route = async (question) => (await run(retrieve, 'Route Intent', { body: { question } })).json;
  assert.equal((await route('Hello there!')).route, 'greeting');
  for (const greeting of ['Hi Sara!', 'Hello, Dr. Sara', 'Hey coach']) {
    assert.equal((await route(greeting)).route, 'greeting');
  }
  assert.equal((await route('Hi, how do I delegate?')).static, false);
  assert.equal((await route('Hi Sara, how do I delegate?')).static, false);
  assert.equal((await route(null)).route, 'invalid');
  assert.equal(retrieve.connections['Static or Search'].main[0][0].node, 'Static Reply');
  assert.equal(retrieve.connections['Static Reply'], undefined);
});

test('local replies reject historical deadlines and participant details without dumping raw dialogue', async () => {
  const voice = { content: 'Mark, audit the feedback loop next Tuesday.', participant_names: ['Mark D.'] };
  const linked = { 'Gated Cosine Search': { frameworks: [], voice_samples: [voice] } };
  for (const answer of ['Audit the feedback loop next Tuesday.', 'Audit it by Tuesday.', 'Tell Mark to audit it.']) {
    const result = (await run(retrieve, 'Grounded Reply',
      { message: { content: JSON.stringify({ answer }) } }, linked)).json;
    assert.equal(result.synthesis, 'evidence_fallback');
    assert.equal(result.answer, 'I found related coaching evidence, but it does not support a verified recommendation for this question.');
  }
});

test('local replies preserve grounded diagnostics and reject new actions in a live draft', async () => {
  const content = 'Table and Shoulder Test — Before confronting a top performer, isolate neurological load versus operational drift. Use the Table and Shoulder Test to identify structural or capacity issues.';
  const linked = { 'Gated Cosine Search': { frameworks: [{ content }], voice_samples: [] } };
  const reply = async answer => (await run(retrieve, 'Grounded Reply', {
    done_reason: 'stop', message: { content: JSON.stringify({ answer }) },
  }, linked)).json;
  const diagnostic = 'Use the Table and Shoulder Test to identify structural or capacity issues.';
  assert.equal((await reply(diagnostic)).synthesis, 'generated');
  const draft = diagnostic + ' If the VP is overloaded, consider delegating tasks or finding a new role for them.';
  const result = await reply(draft);
  assert.equal(result.synthesis, 'evidence_fallback');
  assert.ok(result.answer.includes(content));
  assert.ok(!result.answer.includes('delegating'));
});

test('exports and example environment contain no embedded secrets', () => {
  const folder = new URL('../workflows/', import.meta.url);
  const files = readdirSync(folder).filter(name => name.endsWith('.json')).map(name => 'workflows/' + name);
  for (const file of [...files, '.env.example']) {
    const content = read(file);
    const looksSecret = /\b(?:gsk_[A-Za-z0-9_-]{24,}|sk-[A-Za-z0-9_-]{20,}|Bearer +[A-Za-z0-9_.-]{24,}|[a-f0-9]{64})\b/i;
    assert.ok(!looksSecret.test(content), 'Potential secret in ' + file);
    if (file.endsWith('.json')) {
      assert.ok(JSON.parse(content).nodes.every(node => !Object.hasOwn(node, 'credentials')),
        'Credential binding in ' + file);
    }
  }
  assert.ok(read('.env.example').trim().split(/\r?\n/).every(line =>
    /^(?:POSTGRES_PASSWORD|N8N_ENCRYPTION_KEY)=replace_with_64_char_random_hex$/.test(line)));
});

test('retrieval SQL enforces independent thresholds and zero-match path ends before synthesis', async () => {
  const query = node(retrieve, 'Gated Cosine Search').parameters.query;
  assert.match(query, /stream_type = 'framework'\s+AND 1 - \(embedding <=> \$1::vector\(1024\)\) >= 0\.70/);
  assert.match(query, /stream_type = 'voice_sample'\s+AND 1 - \(embedding <=> \$1::vector\(1024\)\) >= 0\.65/);
  assert.equal(query.match(/LIMIT 2/g).length, 2);
  assert.equal(retrieve.connections['Zero Match Check'].main[0][0].node, 'No Match Reply');
  assert.equal(retrieve.connections['No Match Reply'], undefined);
  assert.equal((await run(retrieve, 'No Match Reply')).json.answer,
    'No documented coaching frameworks match this topic.');
  const linked = { 'Gated Cosine Search': {
    frameworks: [{ session_id: 'sample', id: 'f', similarity: 0.75,
      content: 'Example Test — Diagnose the handoff.\nUse case: Delayed handoff.' }],
    voice_samples: [],
  } };
  const synthesisExpression = node(retrieve, 'Synthesize Coaching Answer').parameters.jsonBody.slice(4, -3);
  const buildRequest = new Function('$json', '$', 'return ' + synthesisExpression);
  const input = { ...linked['Gated Cosine Search'], voice_samples: [{ content: 'Look at the handoff first.' }] };
  const request = buildRequest(input, () => ({ item: { json: { question: 'How do I fix a handoff?' } } }));
  assert.deepEqual(request.messages.map(({ role }) => role),
    ['system', 'user', 'assistant', 'user', 'assistant', 'user']);
  assert.match(request.messages.at(-1).content, /Framework evidence:\nExample Test.*\n\nVoice samples:\nLook at the handoff first\./);
  assert.match(request.messages.at(-1).content, /Question: How do I fix a handoff\?/);
  const valid = { message: { content: JSON.stringify({ answer: 'Use the Example Test to diagnose the handoff.' }) } };
  assert.equal((await run(retrieve, 'Grounded Reply', valid, linked)).json.answer,
    'Use the Example Test to diagnose the handoff.');
  const inventedQuote = { message: { content: JSON.stringify({ answer: 'Example Test says “Invented quote”.' }) } };
  assert.equal((await run(retrieve, 'Grounded Reply', inventedQuote, linked)).json.answer,
    'Look, start with what you can diagnose. Example Test — Diagnose the handoff.');
  const unfinished = { message: { content: JSON.stringify({ answer: 'Example Test starts with a' }) } };
  assert.equal((await run(retrieve, 'Grounded Reply', unfinished, linked)).json.answer,
    'Look, start with what you can diagnose. Example Test — Diagnose the handoff.');
});

test('Groq is opt-in and output checks reject failed reviews and historical dates', async () => {
  assert.equal(groq.active, false);
  assert.equal(node(groq, 'Coaching Question').parameters.path, 'coaching-groq');
  assert.ok(!retrieve.nodes.some(({parameters}) => parameters.url?.includes('groq.com')));
  assert.equal(node(groq, 'Gated Cosine Search').parameters.query,
    node(retrieve, 'Gated Cosine Search').parameters.query);
  assert.equal(groq.connections['Zero Match Check'].main[0][0].node, 'No Match Reply');
  assert.equal(groq.connections['Static or Search'].main[0][0].node, 'Static Reply');
  for (const branch of ['No Match Reply', 'Static Reply']) assert.equal(groq.connections[branch], undefined);
  assert.equal(groq.connections['Completed Groq Draft'].main[1][0].node, 'Grounded Reply');
  const linked = {
    'Gated Cosine Search': { frameworks: [], voice_samples: [{ content: 'Start by observing the handoff.' }] },
    'Synthesize Coaching Answer': { choices: [{ finish_reason: 'stop', message: {
      content: JSON.stringify({ answer: 'Look at the handoff first.' }),
    } }] },
  };
  const approved = { choices: [{ finish_reason: 'stop', message: {
    content: JSON.stringify({ approved: true, unsupported: [], reason: 'The action appears in the evidence.' }),
  } }] };
  assert.equal((await run(groq, 'Grounded Reply', approved, linked)).json.synthesis, 'generated');
  const inconsistentReview = { choices: [{ finish_reason: 'stop', message: {
    content: JSON.stringify({ approved: true, unsupported: ['Added intervention'], reason: 'Unsupported.' }),
  } }] };
  assert.equal((await run(groq, 'Grounded Reply', inconsistentReview, linked)).json.synthesis, 'evidence_fallback');
  assert.equal((await run(groq, 'Grounded Reply', {}, linked)).json.synthesis, 'evidence_fallback');
  linked['Synthesize Coaching Answer'].choices[0].message.content =
    JSON.stringify({ answer: 'Look at the handoff next Tuesday.' });
  assert.equal((await run(groq, 'Grounded Reply', approved, linked)).json.synthesis, 'evidence_fallback');
  for (const name of ['Synthesize Coaching Answer', 'Review Coaching Grounding']) {
    const expression = node(groq, name).parameters.jsonBody.slice(4, -3);
    const build = new Function('$json', '$', 'return ' + expression);
    const data = { ...linked['Gated Cosine Search'], choices: linked['Synthesize Coaching Answer'].choices };
    const get = (name) => ({ item: { json: name === 'Route Intent' ? { question: 'How do I improve handoffs?' } : linked[name] } });
    const body = build(data, get);
    assert.equal(body.response_format.json_schema.strict, true);
    assert.match(body.messages.at(-1).content, /Start by observing the handoff/);
  }
});

test('exports have unique node IDs, valid connections and compilable Code nodes', () => {
  for (const workflow of [ingest, retrieve, groq]) {
    assert.equal(new Set(workflow.nodes.map(({ id }) => id)).size, workflow.nodes.length);
    for (const [name, connection] of Object.entries(workflow.connections)) {
      assert.ok(node(workflow, name));
      for (const output of connection.main) {
        for (const link of output) assert.ok(node(workflow, link.node));
      }
    }
    for (const entry of workflow.nodes.filter(({ type }) => type === 'n8n-nodes-base.code')) {
      assert.doesNotThrow(() => new AsyncFunction('$json', '$', entry.parameters.jsCode));
    }
    for (const entry of workflow.nodes.filter(({ type }) => type === 'n8n-nodes-base.httpRequest')) {
      const expression = entry.parameters.jsonBody;
      assert.ok(expression.startsWith('={{ ') && expression.endsWith(' }}'));
      const body = expression.slice(4, -3);
      assert.ok(!body.includes('}}'), 'Do not close the expression before the end of the body');
      assert.doesNotThrow(() => new Function('$json', '$', 'return ' + body));
    }
  }
});
