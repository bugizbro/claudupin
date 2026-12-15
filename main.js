// Dupin 拡張: `cl` + Space（または Ctrl+Shift+C）で Claude（claude -p、サブスク枠）に聞く。
//
// 流れ: 質問を打って Enter → ask ラッパーが claude を裏で起動してすぐ戻る → 入力欄を空にして
// 会話の一覧へ。一覧は items() の catalogue で ttl 1 秒ごとに読み直すので、「考え中… N 秒」が
// 答えに差し替わる。待ち時間に Dupin の画面を止めず、30 秒の実行上限にも掛からない。
//
// 並び順: パネルは下寄せ（config.jsonc の position: bottom）で、一覧の先頭が入力欄のすぐ上に来て
// 上に向かって伸びる。Dupin の見出し（section）もグループの下に描かれる。なので行は「画面の上から
// 読む順」に組み立て、最後に逆順にして返す（visual()）。見出しは section を使わず普通の行で置く。
// 先頭（入力欄のすぐ上）の行が最初に選ばれる。
//
// 答え: Dupin で文字を折り返して何行にも出せるのは枠（detail）だけ（普通の行は 1 行固定）。
// 最新のやり取りだけ枠で全文（枠は選ばれている行にだけ開くので、使っている最中はこれが最初に選ばれる）、
// それより前は 1 行にまとめて Enter で全文のページを開く。枠の色は config.jsonc の theme.dark.background。
//
// 開くたびに新しい会話から始める: Dupin はパネルが閉じたことを拡張に知らせないので、パネルに一覧が
// 出ている間だけ items() が ttl 1 秒で呼ばれ続けることを使う。最後に呼ばれてから SESSION_GAP_MS 以上
// 空いていたら「一度閉じた」と見なし、今の会話を隠す（hidden）。前の会話は一覧の行から戻せる。
// あわせて行の ID に付ける印（tok）を変え、Dupin が前回選んでいた行を復元しないようにする。
//
// 過去のセッションに接続: Dupin のチャットと Claude Code のセッション（history スクリプトが一覧）から選ぶ。
// Claude Code のセッションは最初の質問で --fork-session して元の会話に書き込まない。接続時はその
// セッションのモデル・エフォートを自動で選び、変更か送信までは「自動入力」と表示する。
//
// 保存先: ~/.local/state/dupin-claude/<conv>/<n>.q（質問）、<n>.json（claude の JSON 出力）、
// <n>.args（使ったモデル・エフォート・フォルダ）。
// storage には kind ごとに 1 レコード: current（今の会話）, settings, seen, sessions（接続先の候補）,
// history（接続した Claude Code セッションの会話）。
import { exec, files, items as catalogue, storage } from 'dupin';

const SCOPE = 'chats';
const SESSION_GAP_MS = 5000; // items() の呼び出しがこれ以上途切れたら、パネルを閉じたと見なす
const MAX_TEXT = 16000; // copy は 16 KiB まで
const MAX_ROWS = 470; // catalogue は 500 件まで
const MAX_MARKDOWN = 30000; // detail.markdown は 32 KiB まで
const AUTO = { text: '自動入力' }; // 接続時に自動で選んだ値の印（行の右に小さく薄く出る）

const MODELS = [
	{ value: 'default', title: '既定', subtitle: 'Claude Code の設定のまま' },
	{ value: 'fable', title: 'Fable' },
	{ value: 'opus', title: 'Opus' },
	{ value: 'sonnet', title: 'Sonnet' },
	{ value: 'haiku', title: 'Haiku', subtitle: 'いちばん速い' },
];
const EFFORTS = [
	{ value: 'default', title: '既定', subtitle: 'Claude Code の設定のまま' },
	{ value: 'low', title: 'low' },
	{ value: 'medium', title: 'medium' },
	{ value: 'high', title: 'high' },
	{ value: 'xhigh', title: 'xhigh' },
	{ value: 'max', title: 'max', subtitle: 'いちばん深く考える（遅い）' },
];
const titleOf = (list, value) => list.find((o) => o.value === value)?.title ?? value;
const known = (list, value) => (list.some((o) => o.value === value) ? value : 'default');

// Dupin は行の文字に制御文字（タブ・CR など）や見えない書式文字（ゼロ幅・双方向制御）があると
// 一覧全体を invalid-field で捨てる（Claude Code の答えのコードにはタブがよく入る）。行にする前に整える
const clean = (s) =>
	String(s)
		.replace(/\r\n?|[\u2028\u2029]/gu, '\n')
		.replace(/\t/gu, '  ')
		.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === '\n' ? c : ''));
const oneLine = (s, n = 120) => {
	const line = clean(s).replace(/\s+/gu, ' ').trim();
	return line.length > n ? `${line.slice(0, n - 1)}…` : line;
};
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}\n\n…（省略）` : s);
const ago = (ms) => {
	const m = Math.round((Date.now() - ms) / 60000);
	if (m < 1) return 'たった今';
	if (m < 60) return `${m} 分前`;
	const h = Math.round(m / 60);
	return h < 24 ? `${h} 時間前` : `${Math.round(h / 24)} 日前`;
};
const tilde = (path) => String(path).replace(/^\/Users\/[^/]+/u, '~');
// 画面の上から読む順の行を、下寄せパネル用に逆順にする
const visual = (rowsTopToBottom) => [...rowsTopToBottom].reverse();
// 見出しの行（グループの上に置く）。何もしない行
const heading = (id, title) => ({ id, title, icon: 'sf:chevron.down' });

// --- storage: kind ごとに 1 レコード ---
async function load(kind) {
	const { records } = await storage.list({ limit: 50 });
	return records.find((r) => r.data && r.data.kind === kind)?.data ?? null;
}
const save = (kind, data) => storage.put({ ...data, kind }, { key: kind });
// パネルを使っている印。items() のほか、ページ表示や操作でも付ける（ページを見ている間は items() が止まるため）
async function touch() {
	const seen = await load('seen');
	await save('seen', { at: Date.now(), tok: seen?.tok ?? 'p' });
}
const getSettings = async () => ({ model: 'default', effort: 'default', auto: {}, ...(await load('settings')) });

// --- 会話ファイル ---
// 会話のターンを古い順に返す。status: pending | done | error
async function readConv(conv) {
	let entries;
	try {
		entries = await files.list(SCOPE, conv);
	} catch {
		return [];
	}
	const names = new Set(entries.map((e) => e.name));
	const ns = entries
		.filter((e) => /^\d+\.q$/u.test(e.name))
		.map((e) => Number.parseInt(e.name, 10))
		.sort((a, b) => a - b);
	const turns = [];
	for (const n of ns) {
		const q = await files.readText(SCOPE, `${conv}/${n}.q`);
		if (!names.has(`${n}.json`)) {
			// .tmp が無い = claude が動いていない（起動前に止められた等）。ask は .tmp を確かめてから戻る
			const running = names.has(`${n}.json.tmp`);
			turns.push(running ? { n, q, status: 'pending' } : { n, q, status: 'error', a: 'claude が起動していません' });
			continue;
		}
		const raw = await files.readText(SCOPE, `${conv}/${n}.json`, { limit: 2 * 1024 * 1024 });
		try {
			const d = JSON.parse(raw);
			if (d.is_error) turns.push({ n, q, status: 'error', a: String(d.result ?? d.api_error ?? 'エラー') });
			else turns.push({ n, q, status: 'done', a: String(d.result ?? ''), session: d.session_id });
		} catch {
			let err = '';
			if (names.has(`${n}.json.err`)) err = await files.readText(SCOPE, `${conv}/${n}.json.err`).catch(() => '');
			turns.push({ n, q, status: 'error', a: oneLine(err || 'claude が答えを返しませんでした', 300) });
		}
	}
	return turns;
}
const lastSession = (turns) => [...turns].reverse().find((t) => t.session)?.session ?? null;

// 次の質問をどう起動するか: 会話に答えがあればその session の続き、無ければ接続先（fork）か新規
function nextLaunch(cur, turns) {
	const own = lastSession(turns);
	if (own) return { session: own, fork: 'nofork' };
	if (cur?.attach?.kind === 'code') return { session: cur.attach.session, fork: 'fork' };
	return { session: 'new', fork: 'nofork' };
}

async function launch(conv, n, prompt, cur, turns) {
	const settings = await getSettings();
	const { session, fork } = nextLaunch(cur, turns);
	const r = await exec.run('chat', {
		conv,
		n: String(n),
		session,
		prompt,
		model: settings.model,
		effort: settings.effort,
		cwd: cur?.cwd ?? 'home',
		fork,
	});
	// 送信したら「自動入力」の印は外す
	if (r.code === 0 && (settings.auto.model || settings.auto.effort)) await save('settings', { ...settings, auto: {} });
	return r;
}

// --- 一覧の行（どれも上から読む順で返す） ---
const HINT = {
	title: '続けて聞くには質問を入力',
	run: 'hint',
	data: { text: '質問を入力して Enter で続けて聞けます（⌘↩ で答えをコピー）' },
};
const copyAction = (text, title) => ({ title, copy: clip(clean(text), MAX_TEXT), alternate: true });
const markdownOf = (a) => clip(clean(a).trim() || '（答えの本文なし）', MAX_MARKDOWN);
const questionRow = (id, q) => ({
	id: `${id}-q`,
	title: oneLine(q, 200),
	icon: 'sf:person.fill',
	actions: [HINT, copyAction(q, '質問をコピー')],
});

// 1 往復: 全文（expanded）か、1 行にまとめた形
function turnRows(id, t, { startedAt, retry, open, expanded }) {
	if (t.status === 'pending') {
		const secs = startedAt ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : null;
		return [
			questionRow(id, t.q),
			{
				id: `${id}-wait`,
				title: secs === null ? '考え中…' : `考え中… ${secs} 秒`,
				icon: 'sf:hourglass',
				actions: [{ title: '回答を待っています', run: 'hint', data: { text: '回答を待っています' } }],
			},
		];
	}
	if (t.status === 'error') {
		return [
			questionRow(id, t.q),
			{
				id: `${id}-err`,
				title: `失敗: ${oneLine(t.a, 200)}`,
				subtitle: '↩ で聞き直す',
				icon: 'sf:exclamationmark.triangle',
				actions: [{ title: '聞き直す', run: 'retry', data: retry }],
			},
		];
	}
	// 最新: 質問を見出しにした枠で、答えの全文（Markdown のまま）
	if (expanded) {
		return [{ id, title: oneLine(t.q, 200), detail: { markdown: markdownOf(t.a) }, actions: [HINT, copyAction(t.a, '答えをコピー')] }];
	}
	return [
		{
			id,
			title: oneLine(t.q),
			subtitle: oneLine(t.a, 200),
			icon: 'sf:text.bubble',
			actions: [{ title: 'このやり取りを開く', push: { view: 'answer', state: open } }, copyAction(t.a, '答えをコピー')],
		},
	];
}

// 会話（古い → 新しい）: 接続した Claude Code セッションのそれまでの会話 → この会話で聞いたもの。
// 最新の 1 往復だけ全文、考え中・失敗はそのまま出す
function conversationRows(cur, turns, history) {
	const all = [
		...(history?.turns ?? []).map((t, i) => ({
			id: `h${i}`,
			t: { ...t, status: 'done' },
			open: { source: 'history', i },
		})),
		...turns.map((t) => ({
			id: `t${t.n}`,
			t,
			retry: { conv: cur.conv, n: t.n },
			open: { source: 'conv', conv: cur.conv, n: t.n },
		})),
	];
	const lastDone = all.map((x) => x.t.status).lastIndexOf('done');
	return all.flatMap((x, i) => turnRows(x.id, x.t, { startedAt: cur.at, retry: x.retry, open: x.open, expanded: i === lastDone }));
}

function attachedRow(cur, history) {
	const a = cur.attach;
	const what = a.kind === 'code' ? 'Claude Code' : 'Dupin のチャット';
	const more =
		a.kind === 'code' && history && history.total > history.turns.length ? ` · 最近の ${history.turns.length} 往復を表示` : '';
	return {
		id: 'attached',
		title: `接続中: ${oneLine(a.title, 80)}`,
		subtitle: `${what} · ${cur.cwd === 'home' ? '~' : tilde(cur.cwd)}${more}`,
		icon: 'sf:link',
		actions: [{ title: '別のセッションに接続', run: 'loadSessions' }],
	};
}

function settingRows(settings, cur, turns, visible) {
	const rows = [
		{
			id: 'model',
			title: `モデル: ${titleOf(MODELS, settings.model)}`,
			subtitle: '↩ で切り替え',
			icon: 'sf:cpu',
			accessories: settings.auto.model ? [AUTO] : [],
			actions: [{ title: 'モデルを選ぶ', push: { view: 'pick', state: { what: 'model' } } }],
		},
		{
			id: 'effort',
			title: `エフォート: ${titleOf(EFFORTS, settings.effort)}`,
			subtitle: '↩ で切り替え',
			icon: 'sf:gauge.with.dots.needle.50percent',
			accessories: settings.auto.effort ? [AUTO] : [],
			actions: [{ title: 'エフォートを選ぶ', push: { view: 'pick', state: { what: 'effort' } } }],
		},
		{
			id: 'connect',
			title: '過去のセッションに接続…',
			subtitle: 'Dupin のチャットや Claude Code のセッションを選び、その続きとして聞く',
			icon: 'sf:clock.arrow.circlepath',
			actions: [{ title: 'セッションを選ぶ', run: 'loadSessions' }],
		},
	];
	if (!visible && cur && (turns.length || cur.attach)) {
		const title = cur.attach?.title ?? oneLine(turns[0]?.q ?? '', 60);
		rows.push({
			id: 'restore',
			title: `前の会話を表示: ${title}`,
			subtitle: '↩ で表示して続ける',
			icon: 'sf:arrow.uturn.backward',
			actions: [{ title: '前の会話を表示', run: 'restore' }],
		});
	}
	return rows;
}

const NEW_ROW = {
	id: 'new',
	title: '新しい会話',
	subtitle: '質問を入力して Enter',
	icon: 'sf:square.and.pencil',
	actions: [{ title: '質問を入力', run: 'hint', data: { text: '質問を入力して Enter で聞けます' } }],
};
async function attachedHistory(cur) {
	if (cur?.attach?.kind !== 'code') return null;
	const history = await load('history');
	return history?.session === cur.attach.session ? history : null;
}

// `cl` + Space で何も打っていないときの一覧（上から読む順）:
//   設定 → 接続中の見出し → 会話（古い → 新しい。最後が最新の答えの枠で、最初に選ばれる）
//   開き直したときは 設定 →（前の会話を表示）→ 「新しい会話」
export async function items() {
	const [seen, settings] = await Promise.all([load('seen'), getSettings()]);
	let cur = await load('current');
	let tok = seen?.tok ?? 'p';
	if (!seen || Date.now() - seen.at > SESSION_GAP_MS) {
		tok = Date.now().toString(36);
		if (cur && !cur.hidden) {
			cur = { ...cur, hidden: true };
			await save('current', cur);
		}
		// 接続先に合わせて自動で選んだモデル・エフォートは、新しい会話では接続前の値に戻す
		if (settings.auto.model || settings.auto.effort) {
			const prev = settings.prev ?? {};
			if (settings.auto.model) settings.model = prev.model ?? 'default';
			if (settings.auto.effort) settings.effort = prev.effort ?? 'default';
			settings.auto = {};
			await save('settings', settings);
		}
	}
	await save('seen', { at: Date.now(), tok });
	const visible = Boolean(cur && !cur.hidden);
	const turns = cur ? await readConv(cur.conv) : [];
	let rows = settingRows(settings, cur, turns, visible);
	if (!visible) {
		rows.push(NEW_ROW);
	} else {
		const history = await attachedHistory(cur);
		const conv = conversationRows(cur, turns, history);
		// 会話の最後（最新の答えの枠・考え中・失敗）が入力欄のすぐ上に来て、最初に選ばれる
		rows = [...rows, ...(cur.attach ? [attachedRow(cur, history)] : []), ...(conv.length ? conv : [NEW_ROW])];
	}
	// 入力欄に近い側から MAX_ROWS 件。ID に tok を付け、開き直したら前回の選択が復元されないようにする
	const out = visual(rows)
		.slice(0, MAX_ROWS)
		.map((r) => ({ ...r, id: `${tok}-${r.id}` }));
	return { ttl: 1, items: out };
}

// 何か打ったとき: 送信行
export async function search(query) {
	const q = query.trim();
	if (!q) return [];
	const cur = await load('current');
	await touch();
	const send = (mode) => ({ prompt: q, mode });
	if (!cur || cur.hidden) {
		return [
			{
				title: q,
				subtitle: '↩ で Claude に聞く',
				icon: 'sf:paperplane',
				actions: [{ title: '聞く', run: 'send', data: send('new') }],
			},
		];
	}
	const where = cur.attach ? `「${oneLine(cur.attach.title, 40)}」の続きとして聞く` : '続けて聞く';
	return [
		{
			title: q,
			subtitle: `↩ ${where} · ⌘↩ 新しい会話で聞く`,
			icon: 'sf:paperplane',
			actions: [
				{ title: '続けて聞く', run: 'send', data: send('continue') },
				{ title: '新しい会話で聞く', run: 'send', data: send('new'), alternate: true },
			],
		},
	];
}

// --- ページ ---
export const views = {
	// 1 行にまとめたやり取りを開いたとき: 質問と答えの全文
	async answer(ctx) {
		await touch();
		const st = ctx.state;
		let turn;
		if (st.source === 'history') turn = (await load('history'))?.turns?.[st.i];
		else turn = (await readConv(st.conv)).find((t) => t.n === st.n && t.status === 'done');
		if (!turn) return { type: 'list', items: [], emptyText: 'このやり取りは見つかりませんでした' };
		return {
			type: 'detail',
			title: oneLine(turn.q, 200),
			markdown: markdownOf(turn.a),
			actions: [{ title: '答えをコピー', copy: clip(clean(turn.a), MAX_TEXT) }],
		};
	},
	async pick(ctx) {
		await touch();
		const what = ctx.state.what;
		const list = what === 'model' ? MODELS : EFFORTS;
		return {
			type: 'list',
			items: list.map((o) => ({
				id: o.value,
				title: o.title,
				subtitle: o.subtitle,
				actions: [{ title: '選ぶ', run: 'setSetting', data: { what, value: o.value } }],
			})),
		};
	},
	// 上から: Claude Code（古い → 新しい）→ Dupin のチャット（古い → 新しい）。見出しは各グループの上
	async sessions() {
		await touch();
		const data = await load('sessions');
		const code = [...(data?.code ?? [])].slice(0, 30).reverse().map((s) => ({
			id: `code-${s.session}`,
			title: oneLine(s.title || '（無題）', 80),
			subtitle: `${tilde(s.cwd)} · ${titleOf(MODELS, s.model)} / ${titleOf(EFFORTS, s.effort)} · ${ago(s.updated)}`,
			icon: 'sf:terminal',
			actions: [{ title: '接続する', run: 'attach', data: { kind: 'code', session: s.session, title: s.title } }],
		}));
		const chats = [...(data?.chats ?? [])].slice(0, 15).reverse().map((c) => ({
			id: `chat-${c.conv}`,
			title: oneLine(c.title || '（無題）', 80),
			subtitle: `${c.turns} 往復 · ${titleOf(MODELS, c.model)} / ${titleOf(EFFORTS, c.effort)} · ${ago(c.updated)}`,
			icon: 'sf:bubble.left.and.bubble.right',
			actions: [
				{
					title: '接続する',
					run: 'attach',
					data: { kind: 'chat', conv: c.conv, title: c.title, model: c.model, effort: c.effort, cwd: c.cwd },
				},
			],
		}));
		const rows = [
			...(code.length ? [heading('h-code', 'Claude Code'), ...code] : []),
			...(chats.length ? [heading('h-chat', 'Dupin のチャット'), ...chats] : []),
		];
		return { type: 'list', emptyText: '過去のセッションが見つかりませんでした', items: visual(rows) };
	},
};

// 接続先のモデル・エフォートを自動で選ぶ。接続前に自分で選んでいた値は prev に残し、開き直したら戻す
async function applyAuto(model, effort) {
	const settings = await getSettings();
	const prev =
		settings.auto.model || settings.auto.effort ? (settings.prev ?? {}) : { model: settings.model, effort: settings.effort };
	await save('settings', {
		...settings,
		model: known(MODELS, model),
		effort: known(EFFORTS, effort),
		auto: { model: true, effort: true },
		prev,
	});
}

const newConvId = () => Date.now().toString(36); // ミリ秒で十分一意（テストで値を固定できるよう乱数は使わない）
const failed = (r) => ({ type: 'toast', text: `起動できませんでした: ${oneLine(r.stderr || `exit ${r.code}`, 200)}` });
const backToChat = async () => {
	await touch();
	catalogue.invalidate();
	return { type: 'enter', command: 'claude', query: '' };
};

export const actions = {
	async send({ prompt, mode }) {
		const cur = await load('current');
		if (mode === 'continue' && cur) {
			const turns = await readConv(cur.conv);
			if (turns.some((t) => t.status === 'pending')) return { type: 'toast', text: 'まだ前の回答を待っています' };
			const r = await launch(cur.conv, turns.length, prompt, cur, turns);
			if (r.code !== 0) return failed(r);
			await save('current', { ...cur, at: Date.now() });
			return backToChat();
		}
		const next = { conv: newConvId(), cwd: 'home', at: Date.now(), hidden: false };
		const r = await launch(next.conv, 0, prompt, next, []);
		if (r.code !== 0) return failed(r);
		await save('current', next);
		return backToChat();
	},
	// 失敗したターンを同じ番号で聞き直す
	async retry({ conv, n }) {
		const cur = await load('current');
		const turns = await readConv(conv);
		const turn = turns.find((t) => t.n === n);
		if (!turn) return { type: 'toast', text: 'この質問は見つかりませんでした' };
		if (turns.some((t) => t.status === 'pending')) return { type: 'toast', text: 'まだ前の回答を待っています' };
		const r = await launch(conv, n, turn.q, cur, turns.filter((t) => t.n < n));
		if (r.code !== 0) return failed(r);
		await save('current', { ...cur, conv, at: Date.now(), hidden: false });
		await touch();
		catalogue.invalidate();
		return { type: 'refresh' };
	},
	async setSetting({ what, value }) {
		const settings = await getSettings();
		settings[what] = value;
		settings.auto = { ...settings.auto, [what]: false };
		await save('settings', settings);
		await touch();
		catalogue.invalidate();
		const label = what === 'model' ? `モデルを ${titleOf(MODELS, value)}` : `エフォートを ${titleOf(EFFORTS, value)}`;
		return { type: 'pop', toast: `${label}にしました` };
	},
	async loadSessions() {
		const r = await exec.run('history-list');
		let d;
		try {
			d = JSON.parse(r.stdout ?? '');
		} catch {
			return { type: 'toast', text: `過去のセッションを読めませんでした: ${oneLine(r.stderr || `exit ${r.code}`, 200)}` };
		}
		await save('sessions', { chats: d.chats ?? [], code: d.code ?? [] });
		await touch();
		return { type: 'push', view: 'sessions', title: '過去のセッションに接続' };
	},
	// 接続先を決めて会話を表示する。モデル・エフォートはそのセッションのものを自動で選ぶ
	async attach(data) {
		let cur;
		let model;
		let effort;
		if (data.kind === 'chat') {
			cur = { conv: data.conv, cwd: data.cwd || 'home', at: Date.now(), hidden: false, attach: { kind: 'chat', title: data.title } };
			model = data.model;
			effort = data.effort;
		} else {
			const r = await exec.run('history-show', { session: data.session });
			let h;
			try {
				h = JSON.parse(r.stdout ?? '');
			} catch {
				return { type: 'toast', text: `会話を読めませんでした: ${oneLine(r.stderr || `exit ${r.code}`, 200)}` };
			}
			await save('history', { session: h.session, title: h.title, total: h.total, turns: h.turns });
			cur = {
				conv: newConvId(),
				cwd: h.cwd || 'home',
				at: Date.now(),
				hidden: false,
				attach: { kind: 'code', session: h.session, title: h.title || data.title },
			};
			model = h.model;
			effort = h.effort;
		}
		cur.attach = { ...cur.attach, model, effort };
		await applyAuto(model, effort);
		await save('current', cur);
		return backToChat();
	},
	// 隠した前の会話を表示して、続けて聞けるようにする
	async restore() {
		const cur = await load('current');
		if (cur) {
			await save('current', { ...cur, hidden: false });
			// 接続先の会話に戻るときは、そのセッションのモデル・エフォートを選び直す（まだ何も送っていない場合）
			if (cur.attach?.model && !lastSession(await readConv(cur.conv))) await applyAuto(cur.attach.model, cur.attach.effort);
		}
		return backToChat();
	},
	hint({ text }) {
		return { type: 'toast', text };
	},
};
