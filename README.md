<p align="center">
  <img src="docs/logo.png" alt="Claudupin" width="280">
</p>

<p align="center">
  <b>ランチャーを開いて、そのまま Claude に聞く。</b><br>
  <a href="https://dupin.app/">Dupin</a> のパネルを Claude とのチャット欄にする拡張機能です。
</p>

<p align="center">
  <img alt="platform" src="https://img.shields.io/badge/platform-macOS-lightgrey">
  <img alt="Dupin extension" src="https://img.shields.io/badge/Dupin-extension-d9774f">
  <img alt="powered by Claude Code" src="https://img.shields.io/badge/powered%20by-Claude%20Code-c15f3c">
  <img alt="dependencies" src="https://img.shields.io/badge/dependencies-none-brightgreen">
</p>

<p align="center">
  <img src="docs/demo.gif" alt="質問を打って、答えが書けた分から表示されるまで" width="720">
</p>

## 特長

- **すぐ聞ける**: `cl` + Space（またはホットキー）で開き、質問を打って Enter。ブラウザもターミナルも開きません
- **書けた分から読める**: 答えは全部できるのを待たず、途中から表示されます
- **会話が続く**: 続けて打てば同じ会話の続きになります。⌘↩ で新しい会話に切り替えられます
- **過去の会話に戻れる**: Dupin でのチャットと Claude Code のセッションを一覧から探して、その続きとして聞けます。Claude Code のセッションは複製して続けるので、元の会話には書き込みません
- **モデルとエフォートを選べる**: 選んだ値は次に開いたときも残ります
- **API キー不要**: Claude Code のログインをそのまま使います
- **依存なし**: `main.js` 1 枚と、macOS 標準の sh / perl / python3 のスクリプトだけ。ビルドも npm install もありません

## 画面

| 答え | 過去のセッションに接続 | モデルの選択 |
| --- | --- | --- |
| ![答えの全文が枠で開く](docs/screenshot.png) | ![過去の会話を一覧から探す](docs/sessions.png) | ![モデルを選ぶ](docs/pick.png) |

上のデモと画像は、実機の録画ではなく `dupin ext render`（Dupin のテスト用の描画）で描いた画面をつないだものです。行のアイコンはこの描画には出ません。

> [!TIP]
> 並び順は、パネルを画面の下に置く設定（`config.jsonc` の `"position": "bottom"`）に合わせています。入力欄に近い行ほど新しく、見出しはグループの外側に来ます。上の画像は既定の位置（上）で描いたものなので、実際には上下が逆に見えます。

## 必要なもの

- macOS
- [Dupin](https://dupin.app/)
- [Claude Code](https://claude.com/claude-code)（`~/.local/bin/claude` にあり、ログイン済みであること）

## インストール

> [!NOTE]
> もともと自分の Mac 用に作ったもので、`package.json` にスクリプトの場所を絶対パス（`/Users/bim/...`）で書いています。手順 2 の書き換えが必要です。

1. Dupin の拡張フォルダに `claude` という名前で置きます（フォルダ名とパッケージ名は `claude` のままにしてください）

   ```sh
   git clone https://github.com/bugizbro/claudupin.git ~/.config/dupin/extensions/claude
   ```

2. `package.json` の `program` 3 か所を、自分のホームのパスに書き換えます

   ```sh
   sed -i '' "s|/Users/bim|$HOME|g" ~/.config/dupin/extensions/claude/package.json
   ```

3. Dupin を開いて `cl` + Space。最初に出る許可の確認に Enter で答えます

ホットキーで直接開きたいときは、Dupin の `config.jsonc` に足します。

```jsonc
"bindings": {
	"cmd+shift+c": { "target": "dupin", "command": "claude" },
},
```

## 使い方

| 操作 | 動き |
| --- | --- |
| `cl` + Space | 開く。開くたびに新しい会話から始まります |
| 質問を打って ↩ | 送る。会話の途中なら続きとして送ります |
| 質問を打って ⌘↩ | 新しい会話として送る |
| ↑ / ↓ | 発言を選ぶ。選んだ発言の全文が枠で開きます |
| 発言の上で ⌘↩ | その発言をコピー |
| 「前の会話を表示」 | 開き直す前の会話に戻る |
| 「過去のセッションに接続…」 | 過去の会話を探す。打った文字で絞り込めます |
| 「モデル」「エフォート」 | 切り替える |

## 仕組み

```
Dupin のパネル ──(main.js)──▶ ask ──▶ claude -p（裏で動く）
       ▲                                   │
       └──── 1 秒ごとに読み直す ◀── ~/.local/state/dupin-claude/
```

- `ask` は `claude -p` を Dupin から切り離して起動し、すぐ戻ります。待っている間もパネルは止まりません
- claude の出力は逐次ファイルに書かれ、拡張がそれを読んで「考え中…」→ 書けた分 → 答え、と差し替えます
- 速く返すため、ツール・MCP・設定の読み込みは切っています。ファイルを読んだりコマンドを動かしたりはしません
- `history` は過去のセッションの一覧を作ります。結果はファイルごとに覚えておき、変わった分だけ読み直します

| ファイル | 役割 |
| --- | --- |
| `package.json` | Dupin のマニフェスト（キーワード、実行できるスクリプト、読めるフォルダ） |
| `main.js` | 拡張の本体。一覧・送信・ページ・操作 |
| `ask` | `claude -p` を裏で起動するラッパー（sh + perl） |
| `history` | 過去のセッションの一覧と会話を JSON で出す（python3） |
| `fixtures/` | `dupin ext test` が再生するテスト |

## 開発

```sh
# 読み込めるか
dupin ext check .
# fixtures を再生
dupin ext test .
# 画面を PNG に描く
dupin ext render . fixtures/16-streaming.json out.png
```

Dupin の制約とその対処、決めた仕様は [SKILL.md](.claude/skills/claude-dupin-dev/SKILL.md) にまとめています。

## 謝辞

- [Dupin](https://dupin.app/): 拡張の API とテストの仕組み
- [Claude Code](https://claude.com/claude-code): 答えを返している本体
- アイコンの図柄は [Material Icons](https://fonts.google.com/icons)（Apache License 2.0）を元にしています
