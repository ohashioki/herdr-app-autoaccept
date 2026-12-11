# herdr-app-autoaccept

[Herdr デスクトップアプリ](https://herdr.dev) 用の mod。監視対象にしたエージェントが `blocked`（承認待ち）になったとき、
**単純な Yes/No 承認ダイアログに限って** 自動で Enter を押します。

TUI 版 herdr 用プラグイン [`rc-mf/herdr-autoaccept`](https://github.com/rc-mf/herdr-autoaccept) の、デスクトップアプリ版にあたります。
TUI 用プラグイン（`herdr-plugin.toml` / `herdr plugin install`）はアプリでは動かないため、アプリの拡張方式である **mod** として作り直しています。

> ⚠️ 自動承認は、質問の中身を理解せずに Enter を押します。信頼できるエージェントだけを監視対象にしてください。

## インストール

```sh
git clone https://github.com/ohashioki/herdr-app-autoaccept.git && cd herdr-app-autoaccept
./install.sh
```

- 書き込むのは `~/.config/herdr-app/mods/autoaccept/` だけです（`HERDR_APP_HOME` または `--home DIR` で変更可）。
  layouts、`keys.json`、`settings.json`、他の mod には触れません。
- インストール前に `herdr-app check` を一時コピーに対して実行し、失敗したら何もインストールしません（`--no-check` で省略）。
- 同名フォルダが既にあり、このインストーラが作ったものでない場合は中止します（`--force` で退避してから入れ替え。削除はしません）。
- アプリは mod ファイルを自動で再読み込みするので、再起動は不要です。
- 更新は `git pull && ./install.sh` です。

## 使い方

1. コマンドパレットで **「Auto-accept: open panel」** を実行すると、小さなフローティングウィンドウが開きます。
2. パネルのエージェント一覧をクリックして監視対象にします（`watching` と表示されます）。**何も選ばない限り、何も承認されません。**
3. モード:
   - **Off**: 何も承認しない
   - **Watchlist**（既定）: 選んだエージェントだけ
   - **All**: 全エージェント（誤クリック防止のため、0.3〜4 秒の間にもう一度クリックして確定）。
     **この状態は保存されません。** パネルを開き直す・アプリを再起動すると必ず Watchlist に戻ります。

**パネルが開いている間だけ動作します。** 閉じる（×）と一切承認しなくなります。
パネルは「kept window」なので、開いたままアプリを終了すると、次回起動時に自動で開き直します
（その場合に復元されるのは Off / Watchlist と監視リストだけで、All は復元されません）。

パレットには他に「watch / unwatch focused agent」「turn off」もあります。キーに割り当てる場合は `keys.json` に例えば次を追加します
（キーが既存の割り当てと衝突しないか確認してください）:

```json
{ "global": { "ctrl-shift-a": "autoaccept.toggle" } }
```

## 承認する条件 / しない条件

次の **すべて** を満たしたときだけ、`hc keys <terminal> enter` を送ります。

| 条件 | 内容 |
|---|---|
| 状態 | エージェントが `blocked`、かつ監視対象（または All） |
| 画面 | `hc read` した画面の最下部が、番号付きの Yes/No メニュー |
| 1 番目 | `1. Yes`（`1. Yesterday…` は不可） |
| 全選択肢 | すべて `Yes…` / `No…` で始まる（ファイル名やブランチ名が混じれば本当の選択なのでスキップ） |
| 拒否肢 | `No…` が 1 つ以上ある |
| カーソル | `❯` 等があるなら 1 番（Yes）の上にある |
| 直前再確認 | Enter の直前にまだ `blocked`、かつ監視対象のまま |
| 頻度 | 同じ端末で 1 分間に 10 回を超えない |

承認すると `Auto-accepted` の通知、スキップすると `Auto-accept skipped: needs a look` の通知（クリックでそのエージェントに移動）が出ます。
1 回の `blocked` 状態につき試行は 1 回だけです。Enter で解決しなかった場合に連打はしません。

TUI 版プラグインとの違い: TUI 版は herdr の検出ルール（`herdr agent explain`）も判定に使えましたが、アプリにはそれが無いため、
画面の構造判定だけで決めます。その分、**最下部であること・カーソル位置・拒否肢の存在・頻度制限** を追加して厳しくしています。

## アンインストール

```sh
./uninstall.sh                 # mod を削除
./uninstall.sh --purge-state   # 保存済みの監視リスト（shared.json の "autoaccept"）も削除。先にアプリを終了してください
```

- 先にパネルを閉じてください（×）。
- インストーラが作ったファイルと、アプリが mod フォルダに生成するファイル（`gpui-kit.d.ts` など）だけを削除します。再帰削除はしません。
  知らないファイルが残っていたらフォルダごと残して警告します。

## 仕組み

- `mods/autoaccept/detect.js`: 画面テキスト → 承認してよいかの判定（純粋関数）
- `mods/autoaccept/limiter.js`: 頻度制限（純粋関数）
- `mods/autoaccept/state.js`: 保存状態のルール（純粋関数）。保存されるのは `off` / `list` と監視リストだけで、`all` は書き込みも復元もしない
- `mods/autoaccept/main.js`: パネル UI、1 秒ごとの `agents()` 走査、`hc read` / `hc keys` の呼び出し
- 同梱の layout は読み取り専用で mod を組み込めないため、レイアウトには置かず、`openOverlay({kind: "window", key, keep: true})` の
  フローティングウィンドウとして常駐させています。パレットから開くのは使い捨ての launcher で、実体のウィンドウを開いてすぐ閉じます。
  そのため mod フォルダ名は `autoaccept` のままにしてください。
- 見た目・挙動・判定ルールの詳細は [`RECIPE.md`](RECIPE.md) にあります（英語。仕様メモとして置いています）。

## 開発

```sh
npm test                          # node:test。判定ロジックと頻度制限
herdr-app check mods/autoaccept   # アプリのランタイムで読み込み検証（初期描画まで）
```

## 検証状況（正直に）

確認済み:
- 単体テスト 29 件（判定ロジック・頻度制限・保存状態のルール）が通る
- 実アプリに対して確認済み（0.1.0）: インストールしたファイルがリポジトリと一致、アプリが mod を認識（`errors: []`）、
  `mod.open` でパネル（kept window）が開き `overlay.close` で閉じる。**その際、保存状態に `mode: "all"` が残っているのを発見**し、
  0.1.1 で「All を保存・復元しない」設計に修正しました
- `herdr-app check`（herdr-app 0.1.21）が通る
- `install.sh` / `uninstall.sh` を、実環境ではなく一時ディレクトリの偽ホームに対して検証済み（新規・更新・既存フォルダ保護・`--force`・未知ファイル保護・パス traversal 無視・`--purge-state`）。`shellcheck` クリーン

利用者の報告による確認（0.1.1・実アプリ）: 使い捨てエージェントを監視対象にして、実際の Claude Code の承認ダイアログが自動承認された（成功）。
どのダイアログ種別で試したか、スキップ側（Yes/No 以外のメニュー）と対照実験（監視外・パネルを閉じた状態）の結果は未記録です。

**未検証**:
- パネルの見た目・クリック操作の詳細（`herdr-app shot` は画面のターミナル内容が写るため使っていません）
- ネットワーク承認（`Do you want to allow this connection?`）など、ダイアログ種別ごとの挙動
- Yes/No 以外のメニューがスキップされること、監視外・パネルを閉じた状態で押されないこと
- `keys.json` の mod コマンド名の表記（`autoaccept.toggle`。型定義には `<mod>:<command>` の記述もあり、コードは両方受け付けます）
- アンインストール後に kept window の記録が残った場合の挙動

最初は使い捨てのエージェント 1 つを監視対象にして、承認・スキップの動きを確かめてから使ってください。
