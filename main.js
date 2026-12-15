// Dupin 拡張: `cl` + Space（または Ctrl+Shift+C）で Claude（claude -p、サブスク枠）に聞く。
//
// 流れ: 質問を打って Enter → ask ラッパーが claude を裏で起動してすぐ戻る → 入力欄を空にして
// 会話の一覧へ。一覧は items() の catalogue で ttl 1 秒ごとに読み直すので、「考え中… N 秒」が
// 書けた分の文章（<n>.json.part）→ 答えに差し替わる。待ち時間に Dupin の画面を止めず、
// 30 秒の実行上限にも掛からない。
//
// 並び順: パネルは下寄せ（config.jsonc の position: bottom）で、一覧の先頭が入力欄のすぐ上に来て
// 上に向かって伸びる。Dupin の見出し（section）もグループの下に描かれる。なので行は「画面の上から
// 読む順」に組み立て、最後に逆順にして返す（visual()）。見出しは section を使わず普通の行で置く。
// 先頭（入力欄のすぐ上）の行が最初に選ばれる。
//
// 会話: 1 往復を「自分の発言」の行と「Claude の発言」の行に分ける（2026-12-15）。
// Dupin で文字を折り返して何行にも出せるのは枠（detail）だけ（普通の行は 1 行固定）で、枠は選ばれている
// 行にだけ開く。なので Claude の行すべてに全文を持たせ、選択を合わせた行の答えがその場で開く
// （前のやり取りを Enter で別ページに開くのはやめた）。最新の答えが入力欄のすぐ上で最初に選ばれる。
// 枠の色は config.jsonc の theme.dark.background（Dupin が不透明に塗る。拡張からは透明にできない）。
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
// <n>.args（使ったモデル・エフォート・フォルダ）。動いている間だけ <n>.json.tmp と <n>.json.part（書けた分）。
// storage には kind ごとに 1 レコード: current（今の会話）, settings, seen, sessions（接続先の候補）,
// history（接続した Claude Code セッションの会話）。
import { exec, files, items as catalogue, storage } from 'dupin';

const SCOPE = 'chats';
const SESSION_GAP_MS = 5000; // items() の呼び出しがこれ以上途切れたら、パネルを閉じたと見なす
const MAX_TEXT = 16000; // copy は 16 KiB まで
const MAX_ROWS = 470; // catalogue は 500 件まで
const MAX_MARKDOWN = 30000; // detail.markdown は 32 KiB まで
// 一覧 1 回の答えは文字が 1 MiB まで。答えの全文（枠）は新しい方からこの文字数まで持たせ、
// それより古い答えは冒頭 SHORT_TEXT 文字だけにする（日本語は 1 文字 3 バイトなので余裕を見る）
const TEXT_BUDGET = 200000;
const SHORT_TEXT = 1000;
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
// 答えの冒頭を 1 行で見せるとき用に、Markdown の記号（見出しの #、**、`、箇条書きの -）を落とす
const plain = (s) =>
	String(s)
		.replace(/^```.*$/gmu, '')
		.replace(/^\s*(#{1,6}|[-*+]|>)\s+/gmu, '')
		.replace(/\*\*|__|`/gu, '')
		.replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1');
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
// 全部を 1 回で読み、kind から引く関数を返す（items() は毎秒呼ばれるので、kind ごとに読み直さない）
async function loadAll() {
	const { records } = await storage.list({ limit: 50 });
	return (kind) => records.find((r) => r.data && r.data.kind === kind)?.data ?? null;
}
const load = async (kind) => (await loadAll())(kind);
const save = (kind, data) => storage.put({ ...data, kind }, { key: kind });
// パネルを使っている印。items() のほか、ページ表示や操作でも付ける（ページを見ている間は items() が止まるため）
async function touch() {
	const seen = await load('seen');
	await save('seen', { at: Date.now(), tok: seen?.tok ?? 'p' });
}
const withDefaults = (settings) => ({ model: 'default', effort: 'default', auto: {}, ...settings });
const getSettings = async () => withDefaults(await load('settings'));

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
	// ターンごとのファイルは並行に読む（毎秒読み直すので、往復が増えても待ちが伸びないように）
	return Promise.all(
		ns.map(async (n) => {
			const q = await files.readText(SCOPE, `${conv}/${n}.q`);
			if (!names.has(`${n}.json`)) {
				// .tmp が無い = claude が動いていない（起動前に止められた等）。ask は .tmp を確かめてから戻る
				if (!names.has(`${n}.json.tmp`)) return { n, q, status: 'error', a: 'claude が起動していません' };
				// 書けた分の文章（ask が .part に足していく）。読む直前に終わって消えていたら、次の読み直しで答えになる
				let a = '';
				if (names.has(`${n}.json.part`)) {
					a = await files.readText(SCOPE, `${conv}/${n}.json.part`, { limit: 2 * 1024 * 1024 }).catch(() => '');
				}
				return { n, q, status: 'pending', a };
			}
			const raw = await files.readText(SCOPE, `${conv}/${n}.json`, { limit: 2 * 1024 * 1024 });
			try {
				const d = JSON.parse(raw);
				if (d.is_error) {
					// 続きのセッションが見つからないときなどは result が無く、理由は .err にだけ出る
					let why = d.result ?? d.api_error;
					if (!why && names.has(`${n}.json.err`)) why = await files.readText(SCOPE, `${conv}/${n}.json.err`).catch(() => '');
					return { n, q, status: 'error', a: oneLine(why || 'エラー', 300) };
				}
				return { n, q, status: 'done', a: String(d.result ?? ''), session: d.session_id };
			} catch {
				let err = '';
				if (names.has(`${n}.json.err`)) err = await files.readText(SCOPE, `${conv}/${n}.json.err`).catch(() => '');
				return { n, q, status: 'error', a: oneLine(err || 'claude が答えを返しませんでした', 300) };
			}
		}),
	);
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
// コピーする文字が空だと Dupin が一覧を丸ごと捨てる（`actions[n].copy` is empty）。Claude Code の会話には
// 答えの文章が無いターン（ツールだけ動いて中断など）があるので、空ならアクションごと出さない（2026-12-15）
const copyActions = (text, title, max = MAX_TEXT) => {
	const copy = clip(clean(text).trim(), Math.min(max, MAX_TEXT));
	return copy ? [{ title, copy, alternate: true }] : [];
};
// アイコンはどれも assets/ の色付きの画像（設定や状態の行は角丸の四角、発言者は丸）。図柄は Material Icons
// （Google、Apache License 2.0）で、自分のアイコンだけは丸で切り抜いた頭と肩を描いたもの。
// 枠（detail card）の見出しは Dupin が行の title の文字だけを描くので、開いた枠には icon は出ない
// （results.rs の card()）。title に絵文字を付ける案は見た目がよくないので撤回した。アイコン用のフォント
// （Nerd Font などの私用領域の文字）も Dupin は描かず豆腐になる（2026-12-15）
const ICON_ME = 'assets/me.svg'; // 青
const ICON_CLAUDE = 'assets/claude.svg'; // オレンジ

// 打った文字をそのまま Markdown の枠に出すための変換。記号を \\ で打ち消し（# や - が見出しや箇条書きに
// ならないように）、改行は行末の \\ で強制改行にする（Dupin は普通の改行を空白に変える）。字下げは NBSP で残す
const literal = (s) =>
	clean(s)
		.trim()
		.split(/\n{2,}/u)
		.map((para) =>
			para
				.split('\n')
				.map((l) => l.replace(/^ +/u, (m) => '\u00a0'.repeat(m.length)).replace(/[!-/:-@[-`{-~]/gu, '\\$&'))
				.join('\\\n'),
		)
		.join('\n\n');

// 自分の発言の行。Claude の行と同じく、選ばれている間は枠が開いて全文が出る（2026-12-15）。
// 枠の見出しは行の title なので、title は「自分」にして質問の冒頭は subtitle に置く
const questionRow = (id, q, max = MAX_MARKDOWN) => ({
	id: `${id}-q`,
	title: '自分',
	icon: ICON_ME,
	subtitle: oneLine(q, 200) || '（本文なし）',
	detail: { markdown: clip(literal(clip(clean(q).trim(), max)) || '（本文なし）', MAX_MARKDOWN) },
	actions: [HINT, ...copyActions(q, '質問をコピー', max)],
});
// Claude の発言の行。選ばれている間だけ枠が開いて全文（Markdown のまま）が出る。
// 枠の見出しには行の title がそのまま大きく出るので、title は「Claude」にして答えの冒頭は subtitle に置く。
// max: 全文に使える文字数（一覧全体で 1 MiB までなので、古い答えは conversationRows が短くする）
const answerRow = (id, a, max) => ({
	id: `${id}-a`,
	title: 'Claude',
	icon: ICON_CLAUDE,
	subtitle: oneLine(plain(a), 200) || '（答えの本文なし）',
	detail: { markdown: clip(clean(a).trim() || '（答えの本文なし）', Math.min(max, MAX_MARKDOWN)) },
	actions: [HINT, ...copyActions(a, '答えをコピー', max)],
});

// 1 往復 = 自分の発言の行 + Claude の発言の行（考え中・失敗もこの 2 行）
function turnRows(id, t, { startedAt, retry, max }) {
	if (t.status === 'pending') {
		const secs = startedAt ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : null;
		const WAIT = [{ title: '回答を待っています', run: 'hint', data: { text: '回答を待っています' } }];
		// 書けた分があれば、答えの行と同じ形（同じ ID）で出す。終わっても選択と枠がそのまま答えに引き継がれる（2026-12-15）
		const partial = clean(t.a ?? '').trim();
		if (partial) {
			const writing = secs === null ? '書いています…' : `書いています… ${secs} 秒`;
			return [
				questionRow(id, t.q, max),
				{
					id: `${id}-a`,
					title: 'Claude',
					icon: ICON_CLAUDE,
					subtitle: writing,
					// 枠が開いている間は subtitle が見えないので、まだ途中だと分かるよう枠の末尾にも書く
					detail: { markdown: `${clip(partial, Math.min(max, MAX_MARKDOWN) - 100)}\n\n_${writing}_` },
					actions: WAIT,
				},
			];
		}
		return [
			questionRow(id, t.q, max),
			{
				id: `${id}-wait`,
				title: secs === null ? '考え中…' : `考え中… ${secs} 秒`,
				icon: 'assets/wait.svg',
				actions: WAIT,
			},
		];
	}
	if (t.status === 'error') {
		return [
			questionRow(id, t.q, max),
			{
				id: `${id}-err`,
				title: `失敗: ${oneLine(t.a, 200)}`,
				subtitle: '↩ で聞き直す',
				icon: 'assets/error.svg',
				actions: [{ title: '聞き直す', run: 'retry', data: retry }],
			},
		];
	}
	return [questionRow(id, t.q, max), answerRow(id, t.a, max)];
}

// 会話（古い → 新しい）: 接続した Claude Code セッションのそれまでの会話 → この会話で聞いたもの。
// 全文は新しい答えから順に TEXT_BUDGET 文字まで持たせ、使い切ったらそれより古い答えは冒頭だけにする
function conversationRows(cur, turns, history) {
	const all = [
		...(history?.turns ?? []).map((t, i) => ({ id: `h${i}`, t: { ...t, status: 'done' } })),
		...turns.map((t) => ({ id: `t${t.n}`, t, retry: { conv: cur.conv, n: t.n } })),
	];
	let budget = TEXT_BUDGET;
	const groups = [];
	for (const x of [...all].reverse()) {
		const max = budget > 0 ? MAX_MARKDOWN : SHORT_TEXT;
		// 枠の全文とコピー用の文字の両方が一覧に載る
		if (x.t.status !== 'error') budget -= Math.min(String(x.t.a ?? '').length, max) * 2;
		// 質問も枠（記号の打ち消しで最大 2 倍）とコピー用で載る
		budget -= Math.min(String(x.t.q ?? '').length, max) * 3;
		groups.unshift(turnRows(x.id, x.t, { startedAt: cur.at, retry: x.retry, max }));
	}
	return groups.flat();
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
		icon: 'assets/link.svg',
		actions: [{ title: '別のセッションに接続', run: 'loadSessions' }],
	};
}

function settingRows(settings, cur, turns, visible) {
	const rows = [
		{
			id: 'model',
			title: `モデル: ${titleOf(MODELS, settings.model)}`,
			subtitle: '↩ で切り替え',
			icon: 'assets/model.svg',
			accessories: settings.auto.model ? [AUTO] : [],
			actions: [{ title: 'モデルを選ぶ', push: { view: 'pick', state: { what: 'model' } } }],
		},
		{
			id: 'effort',
			title: `エフォート: ${titleOf(EFFORTS, settings.effort)}`,
			subtitle: '↩ で切り替え',
			icon: 'assets/effort.svg',
			accessories: settings.auto.effort ? [AUTO] : [],
			actions: [{ title: 'エフォートを選ぶ', push: { view: 'pick', state: { what: 'effort' } } }],
		},
		{
			id: 'connect',
			title: '過去のセッションに接続…',
			subtitle: 'Dupin のチャットや Claude Code のセッションを選び、その続きとして聞く',
			icon: 'assets/connect.svg',
			actions: [{ title: 'セッションを選ぶ', run: 'loadSessions' }],
		},
	];
	if (!visible && cur && (turns.length || cur.attach)) {
		const title = cur.attach?.title ?? oneLine(turns[0]?.q ?? '', 60);
		rows.push({
			id: 'restore',
			title: `前の会話を表示: ${title}`,
			subtitle: '↩ で表示して続ける',
			icon: 'assets/restore.svg',
			actions: [{ title: '前の会話を表示', run: 'restore' }],
		});
	}
	return rows;
}

const NEW_ROW = {
	id: 'new',
	title: '新しい会話',
	subtitle: '質問を入力して Enter',
	icon: 'assets/new.svg',
	actions: [{ title: '質問を入力', run: 'hint', data: { text: '質問を入力して Enter で聞けます' } }],
};
function attachedHistory(cur, history) {
	if (cur?.attach?.kind !== 'code') return null;
	return history?.session === cur.attach.session ? history : null;
}

// `cl` + Space で何も打っていないときの一覧（上から読む順）:
//   設定 → 接続中の見出し → 会話（古い → 新しい。最後が最新の Claude の行で、最初に選ばれて枠が開く）
//   開き直したときは 設定 →（前の会話を表示）→ 「新しい会話」
export async function items() {
	const get = await loadAll();
	const seen = get('seen');
	const settings = withDefaults(get('settings'));
	let cur = get('current');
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
	const visible = Boolean(cur && !cur.hidden);
	const [turns] = await Promise.all([cur ? readConv(cur.conv) : [], save('seen', { at: Date.now(), tok })]);
	let rows = settingRows(settings, cur, turns, visible);
	if (!visible) {
		rows.push(NEW_ROW);
	} else {
		const history = attachedHistory(cur, get('history'));
		const conv = conversationRows(cur, turns, history);
		// 会話の最後（最新の Claude の行・考え中・失敗）が入力欄のすぐ上に来て、最初に選ばれる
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
				icon: 'assets/send.svg',
				actions: [{ title: '聞く', run: 'send', data: send('new') }],
			},
		];
	}
	const where = cur.attach ? `「${oneLine(cur.attach.title, 40)}」の続きとして聞く` : '続けて聞く';
	return [
		{
			title: q,
			subtitle: `↩ ${where} · ⌘↩ 新しい会話で聞く`,
			icon: 'assets/send.svg',
			actions: [
				{ title: '続けて聞く', run: 'send', data: send('continue') },
				{ title: '新しい会話で聞く', run: 'send', data: send('new'), alternate: true },
			],
		},
	];
}

// --- ページ ---
export const views = {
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
	// 上から: Claude Code（古い → 新しい）→ Dupin のチャット（古い → 新しい）。見出しは各グループの上。
	// ページで打った文字では Dupin は行を絞らない（view が ctx.query を受け取って自分で絞る）。
	// 2026-12-15 までは絞っておらず、打っても一覧が変わらなかった。
	// 探す範囲は広く: タイトル・フォルダ・モデル・エフォート・ID・質問の本文（history の text）。
	// 空白で区切った語をすべて含むものを残す。一覧は新しい 30 件でも、検索は history が出した全件から探す。
	// Claude Code の見出しは 30 行上にあって開いた時点では見えないので、各行の subtitle にも種別を書く。
	async sessions(ctx) {
		await touch();
		const data = await load('sessions');
		const norm = (v) => String(v ?? '').normalize('NFKC').toLowerCase();
		const terms = norm(ctx?.query).split(/\s+/u).filter(Boolean);
		const hit = (...fields) => {
			const hay = norm(fields.join('\n'));
			return terms.every((t) => hay.includes(t));
		};
		// タイトルや subtitle に出ていない語で当たったときは、本文の当たった辺りを見せる
		const snippet = (text, shown) => {
			const t = terms.find((x) => !norm(shown).includes(x));
			const body = String(text ?? '');
			const at = t ? norm(body).indexOf(t) : -1;
			if (at < 0) return '';
			const from = Math.max(0, at - 12);
			return `${from ? '…' : ''}${oneLine(body.slice(from), 40)} · `;
		};
		const code = (data?.code ?? [])
			.filter((s) => hit('Claude Code', s.title, s.cwd, tilde(s.cwd), s.model, titleOf(MODELS, s.model), s.effort, titleOf(EFFORTS, s.effort), s.session, s.text))
			.slice(0, 30)
			.reverse()
			.map((s) => {
				const title = oneLine(s.title || '（無題）', 80);
				const tail = `${tilde(s.cwd)} · ${titleOf(MODELS, s.model)} / ${titleOf(EFFORTS, s.effort)} · ${ago(s.updated)}`;
				return {
					id: `code-${s.session}`,
					title,
					subtitle: `Claude Code · ${snippet(s.text, `Claude Code ${title} ${tail} ${s.cwd} ${s.model} ${s.effort} ${s.session}`)}${tail}`,
					icon: 'assets/terminal.svg',
					actions: [{ title: '接続する', run: 'attach', data: { kind: 'code', session: s.session, title: s.title } }],
				};
			});
		const chats = (data?.chats ?? [])
			.filter((c) => hit('Dupin のチャット', c.title, c.cwd, c.model, titleOf(MODELS, c.model), c.effort, titleOf(EFFORTS, c.effort), c.conv, c.text))
			.slice(0, 15)
			.reverse()
			.map((c) => {
				const title = oneLine(c.title || '（無題）', 80);
				const tail = `${c.turns} 往復 · ${titleOf(MODELS, c.model)} / ${titleOf(EFFORTS, c.effort)} · ${ago(c.updated)}`;
				return {
					id: `chat-${c.conv}`,
					title,
					subtitle: `${snippet(c.text, `Dupin のチャット ${title} ${tail} ${c.cwd} ${c.model} ${c.effort} ${c.conv}`)}${tail}`,
					icon: 'assets/chat.svg',
					actions: [
						{
							title: '接続する',
							run: 'attach',
							data: { kind: 'chat', conv: c.conv, title: c.title, model: c.model, effort: c.effort, cwd: c.cwd },
						},
					],
				};
			});
		const rows = [
			...(code.length ? [heading('h-code', 'Claude Code の過去のセッション'), ...code] : []),
			...(chats.length ? [heading('h-chat', 'Dupin のチャット'), ...chats] : []),
		];
		return {
			type: 'list',
			emptyText: terms.length ? '合うセッションがありません' : '過去のセッションが見つかりませんでした',
			items: visual(rows),
		};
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
