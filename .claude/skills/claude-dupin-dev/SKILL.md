---
name: claude-dupin-dev
description: "このリポジトリ（Dupin 拡張 claude：`cl` + Space / Ctrl+Shift+C で claude -p に聞くチャット）の開発ルール。main.js・ask・history・package.json・fixtures を読む・直す・足す・テストするとき、拡張の不具合（考え中のまま、起動できない、許可を聞かれる、並び順や選択がおかしい）を調べるとき、表示や操作を変えるときに、作業の前に必ず読む。"
---

# claude-dupin の開発ルール

Dupin のパネルから Claude（`claude -p`、サブスク枠）に聞く自作拡張。自分の Mac 専用（パスに `/Users/bim/...` を直書き）。
Dupin 自体の仕様は `dupin-ask` スキルの方法で、入っている版のドキュメントとソースから確かめる。

## 構成

| ファイル | 役割 |
| --- | --- |
| `package.json` | マニフェスト（`dupin` キー）。keyword `cl`、`exec` 3 つ（`chat` / `history-list` / `history-show`）、`files`（`chats`）、`storage` |
| `main.js` | 拡張本体。`items()`（一覧、ttl 1 秒）、`search()`（送信行）、`views`（`pick` / `sessions`）、`actions` |
| `ask` | `/bin/sh`。`claude -p` を Dupin から切り離して裏で起動し、すぐ戻る。claude の逐次出力（stream-json）は `/usr/bin/perl` が受け、書けた分の文章を `<n>.json.part` に足し、最後の result の行だけを `<n>.json` にする |
| `history` | `/usr/bin/python3 -I`。過去のセッション（Dupin のチャットと Claude Code）の一覧と会話を JSON で出す。一覧の結果はファイルごとに `~/.cache/dupin-claude/history-list.json` に覚える（更新時刻とサイズが同じなら読み直さない。作り方を変えたら `CACHE_VERSION` を上げる） |
| `fixtures/*.json` | `dupin ext test` が再生するテスト |

- 読み込み: `~/.config/dupin/extensions/claude` → このリポジトリへの直リンク（`~/home/projects/dotfiles/nix/home/dupin.nix`）。編集は switch なしで反映される。
- 会話の保存先: `~/.local/state/dupin-claude/<conv>/<n>.q`（質問）、`<n>.json`（claude の出力）、`<n>.args`（モデル・エフォート・フォルダ）。動いている間だけ `<n>.json.tmp` と `<n>.json.part`（書けた分の文章）がある。
- storage は kind ごとに 1 レコード: `current` / `settings` / `seen` / `sessions` / `history`。
- ホットキーは `dotfiles/dupin/config.jsonc` の `bindings`（`ctrl+shift+c` → `claude`）。

## 変えてはいけないもの

- **パッケージ名 `claude` とフォルダ名 `claude`。** 変えると許可・storage・会話の記録・ホットキーが切れる。名前は Claudupin（GitHub は bugizbro/claudupin、表示名 `dupin.title` も Claudupin、ロゴは `docs/logo.png`。2026-12-15）だが、パッケージ名とフォルダ名は `claude` のまま。
- **`package.json` の `capabilities`（`exec` の `program` / `args`、`files`）は必要なときだけ変える。** 変えると Dupin が許可を聞き直す。変えたら「初回に Enter で許可が要る」とユーザーに伝える。
- **Dupin 本体には触らない。** 本体を直さないとできないこと（答えの枠の透明化など）は、そう伝えて代わりの案を出す。

## 作業の進め方

1. 変える前に、Dupin の仕様を入っている版のドキュメントで確かめる（`docs/features/extension-api.md`、`extension-manifest.md`、`extension-permissions.md`、`extension-testing.md`、型は `sdk/dupin.d.ts`）。
2. 動きを変えたら、対応する fixture を足すか直す。
3. 終わる前に必ず両方を通す:

   ```sh
   dupin ext check /Users/bim/home/projects/claude-dupin
   dupin ext test /Users/bim/home/projects/claude-dupin
   ```

4. 見た目を変えたら描画して自分の目で確かめる（出力先は scratchpad など、リポジトリの外）:

   ```sh
   dupin ext render /Users/bim/home/projects/claude-dupin fixtures/<名前>.json <出力>.png [--step N]
   ```

5. `ask` / `history` を変えたら、単体でも動かす。Dupin と同じ最小の環境（`env -i PATH=/usr/bin:/bin ...`）で試す。テストで作った `~/.local/state/dupin-claude/<conv>` は消す。
6. 報告では「fixtures で確かめたこと」と「実際のパネルではまだ確かめていないこと」を分けて書く。

### fixtures

- ファイル名は `<連番>-<内容>.json`。`description` に何を確かめるかを日本語で書く。
- `environment.now` で時刻を固定する。会話 ID（`newConvId()`）は時刻から作るので、乱数を使わない。
- `replies.exec` に `profile` と期待する `args` を書くと、`ask` / `history` に渡す引数まで検査できる。
- `dupin ext test --update` は期待値を書き換える。差分を読んで、意図した変化だけか確かめてから使う。`expect` の無いステップにも全部の期待値を書き足すので、1 つだけ更新したいときはリポジトリの外に写したフォルダで実行して、その fixture だけ戻す（2026-12-15 に全 fixture が書き換わった）。

### やってはいけない操作

- **サブコマンドなしの `dupin` や開発版（`target/debug/dupin`）を立ち上げたままにしない。** 常駐の Dupin とホットキー・storage を取り合う。
- **ユーザーが画面を操作しているときに、パネルへキーを送らない**（osascript など）。入力を邪魔し、別のアプリに Enter が届いたことがある。パネルでの確認はユーザーに頼む。
- 自分が起動していないプロセスは止めない。
- コミット・push・GitHub リポジトリの作成は、頼まれたときだけ。

## Dupin の制約と、それへの対処（壊さないこと）

| 制約 | いまの対処 |
| --- | --- |
| `exec` は 30 秒で打ち切られ、その間は画面が待つ | `ask` は claude を `perl` の `setsid` で切り離してすぐ戻る。拡張は `files` 権限で結果ファイルを読み、`items()` の `ttl: 1` で「考え中… N 秒」→ 答えに差し替える |
| ラッパーが終わると Dupin がプロセスグループごと片付ける | `ask` は切り離した子が `<n>.json.tmp` を作るまで待ってから exit する。拡張は `.tmp` も `.json` も無いターンを「claude が起動していません」と出す |
| `exec` の値は `--` の後でないと `-` 始まりを渡せない | `args` の先頭に `--`。`ask` / `history` は先頭の `--` を読み飛ばす |
| Dupin からは `PATH=/usr/bin:/bin` だけで起動され、`USER` も無い | `ask` で `USER` / `HOME` を補う（無いと claude が Not logged in）。コマンドはフルパス。`history` は macOS 標準の `/usr/bin/python3` だけで動かす |
| `claude --bare` は OAuth を読まない | 使わない。代わりに `--tools "" --strict-mcp-config --setting-sources "" --disable-slash-commands` で軽くする |
| パネルが閉じたことは拡張に知らされない | `items()` が 1 秒ごとに呼ばれることを使い、5 秒（`SESSION_GAP_MS`）途切れたら閉じたと見なす。ページ表示中は `items()` が止まるので `views` / `actions` でも `touch()` する |
| 開き直すと Dupin が前に選んでいた行を復元する | 開き直しのたびに行 ID の印（`tok`）を変える |
| パネルは下寄せ（`position: bottom`）で、一覧は入力欄から上へ伸びる。section の見出しもグループの下に描かれる | 行は「画面の上から読む順」に組み、最後に `visual()` で逆順にする。見出しは section を使わず普通の行（`heading()`）で置く |
| 普通の行は 1 行固定（subtitle も 1 行）。折り返して何行も出せるのは detail card だけで、card は選ばれている行にだけ開き、不透明色（`theme.dark.background`、`results.rs` の `.fill(t.card)`）で塗られる。枠の見出しは行の title が大きく出る。マウスを乗せただけでは行は選ばれない（クリックは Enter と同じ） | 発言の行は title を発言者（「Claude」「自分」）、本文の冒頭を subtitle にして、全文を detail に持たせる。発言者の印は行の icon（Material Icons の SVG）。枠の見出しに行の icon は出ない（`card()` が title の文字だけを描く）。title に絵文字を付ける案は撤回した（2026-12-15）。自分の発言は `literal()` で記号を打ち消して打ったまま出す。最新の Claude の行を入力欄のすぐ上＝最初に選ばれる位置に置く |
| 一覧 1 回の答えは文字が 1 MiB まで | 全文は新しい答えから `TEXT_BUDGET` 文字まで。それより古い答えは冒頭 `SHORT_TEXT` 文字だけ |
| 行の文字にタブ・CR・ゼロ幅などがあると、Dupin が items を `invalid-field` で丸ごと捨てて開けなくなる（2026-12-15） | 行や Markdown にする前に `clean()` を通す |
| `copy` が空のアクションがあると、Dupin が items を丸ごと捨てて「Claude failed … `copy` is empty」になる。Claude Code の会話には答えの文章が無いターンがある（2026-12-15） | 空ならコピーのアクションを出さない（`copyActions()`）。空の title / subtitle は「（本文なし）」に置き換える |
| catalogue は 500 件まで、`copy` は 16 KiB まで | `MAX_ROWS` 470、`MAX_TEXT` 16000 |
| 行の Enter が `copy` だとパネルが閉じる | 答えの行の Enter は案内（`hint`）、コピーは ⌘↩（`alternate: true`） |
| Claude Code のセッションに `--resume` すると元の会話に書き込む | 接続後の最初の質問は `--fork-session`、実行はそのセッションの cwd。2 問目以降は fork した側の `session_id` を続ける |
| `claude -p` の会話も `~/.claude/projects` に残る | `history` は `entrypoint` が `sdk-cli` のセッションを一覧から除く |

## ユーザーが決めた仕様（勝手に戻さない）

- 開くたびに**新しい会話**から始める。前の会話はいきなり出さず、「前の会話を表示」の行で戻す。
- 開き直したら選択状態はクリアし、先頭の行が選ばれた状態にする。
- 会話は 1 往復を**「自分の発言」の行と「Claude の発言」の行に分ける**（2026-12-15）。Claude の行はどれも全文の枠（detail card、Markdown のまま）を持ち、選択を合わせた行の枠がその場で開く。自分の発言の行も同じ枠の形で出す（2026-12-15）。前のやり取りを Enter で別ページに開く形（`views.answer`）は廃止。「枠あり / 枠なし」の切り替えも廃止。答えを 1 行ずつ別の行に分ける表示は「ダサい・単語の途中で切れる」で撤回した（2026-12-15）。
- 「続けて質問を入力」の行は置かない（最新の答えの枠が最初に選ばれるようにするため）。
- 待っている間の Enter でパネルから抜けない。待ち中の二重送信はしない（「まだ前の回答を待っています」）。失敗した行の Enter は聞き直し。
- 「過去のセッションに接続」は Dupin のチャットと Claude Code の両方から選べる。接続したらそれまでの会話を表示し、接続中の見出しは会話の上に置く。
- 「過去のセッションに接続」のページは打った文字で絞る（2026-12-15）。探す範囲は広く: タイトル・フォルダ・モデル・エフォート・ID・質問の本文（`history list` の `text`）。ページの絞り込みは Dupin がやらないので `views.sessions` が `ctx.query` で絞る。Claude Code の行は subtitle の先頭に「Claude Code · 」を書く（見出しが 30 行上で見えないため）。
- 接続時はそのセッションのモデル・エフォートを自動で選び、変更か送信まで行の右に「自動入力」と小さく薄く出す（`accessories`）。開き直したら自動で選んだ値は接続前の値（`settings.prev`）に戻して印を消す。「前の会話を表示」で接続先に戻ると選び直す。
- モデル・エフォートの選択は storage に保持する。
- 「ターミナルで続ける」と cmux への依存は削除した。再提案しない。
- 画面を開くまでの速さを優先する（Enter から「考え中」までを待たせない）。
- 待っている間、書けた分の答えを途中から出す（2026-12-15）。行は答えと同じ ID・同じ形にして、終わったらそのまま答えに変わる。
- 入力内容からのモデル・エフォートの自動選択は不要（2026-12-15）。再提案しない。
- `ask` の指示文は「返事そのものだけ・方針や指示への言及は書かない」。以前の「要点を先に簡潔に Markdown で」は、まれに英語の方針文を答えとして返させた。

## 書き方

- コメントと画面の文言は日本語。コメントには「なぜそうしているか」（Dupin の制約、実際に起きた不具合と日付）を残す。
- `main.js` は依存なしの ES モジュール（`import ... from 'dupin'` だけ）。npm パッケージやビルド手順を足さない。インデントはタブ。
- 頼まれていない機能・設定・行は足さず、提案にとどめる。足す前に、Dupin の既存機能で足りないかを調べて報告する。
- 使いづらさの指摘を受けたら、原因（Dupin の制約か、拡張の作りか）を調べてから直し、直せない点は選択肢を示して決めてもらう。
