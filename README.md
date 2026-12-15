<p align="center">
  <img src="docs/logo.png" alt="Claudupin" width="320">
</p>

# Claudupin

[Dupin](https://dupin.app/)（macOS のランチャー）のパネルから Claude に聞くための拡張機能です。
`cl` + Space で開き、質問を打って Enter で送ります。答えは書けた分から順に表示されます。

- Claude Code の `claude -p` を裏で動かします（API キーではなく、Claude Code のログインを使います）
- 続けて質問できます。モデルとエフォートを選べます
- 過去の会話（Dupin のチャットと Claude Code のセッション）を探して、その続きとして聞けます

## 必要なもの

- macOS と Dupin
- Claude Code（`~/.local/bin/claude`、ログイン済み）
- macOS 標準の `/usr/bin/python3` と `/usr/bin/perl`

## 入れ方

自分の Mac 用に作ったもので、`package.json` に `/Users/bim/...` のパスを直接書いています。
使うときは次のとおりにしてください。

1. このリポジトリを `~/.config/dupin/extensions/claude` に置く（フォルダ名とパッケージ名は `claude` のまま）
2. `package.json` の `program` のパスを、自分のホームに合わせて書き換える
3. Dupin で `cl` + Space を押し、最初に出る許可の確認に Enter で答える

## 開発

```sh
dupin ext check .
dupin ext test .
```

構成と決まりごとは [.claude/skills/claude-dupin-dev/SKILL.md](.claude/skills/claude-dupin-dev/SKILL.md) にあります。
