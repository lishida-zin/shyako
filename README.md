# 家庭の在庫管理

食品や日用品を、家族でいっしょに管理します。
スマホで「買った」「使った」を記録すると、のこりの数や買い足す物が分かります。

[おためしページ](https://lishida-zin.github.io/shyako/?demo=1) では、サンプルの在庫で操作を試せます。
操作の記録は使っているブラウザーに保存されます。
「設定」の「テーマカラー」から、標準やダークなど12種類を選べます。文字も教科書風、明朝体、手書き風など8種類から選べます。
おためしページでは [ポップ配色](https://lishida-zin.github.io/shyako/?demo=1&palette=pop) と [パステル配色](https://lishida-zin.github.io/shyako/?demo=1&palette=pastel) を切り替えられます。

## 手元で画面を試す

Node.js 24と、`package.json` に指定されたバージョンのpnpmを使います。

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

端末に出た `localhost` のアドレスを開き、末尾に `?demo=1` を付けます。
サンプルの在庫で試せます。デモにはSupabaseの設定は不要です。

```powershell
pnpm test
pnpm build
pnpm preview
```

## 初めて公開するとき

### 1. Supabaseに保存先を作る

1. [Supabaseの管理画面](https://supabase.com/dashboard)で、このアプリ用のプロジェクトを一つ作ります。
2. **Authentication → Sign In / Providers** で、ユーザー登録と **Allow anonymous sign-ins** を有効にします。家族が招待リンクで参加するための設定です。
3. Supabase CLIでログインし、新しく作ったプロジェクトに接続します。`PROJECT_REF` は自分のプロジェクトの参照IDに置き換えます。

   ```powershell
   supabase login
   supabase link --project-ref PROJECT_REF
   supabase db push --dry-run
   supabase db push
   ```

   この操作で `supabase/migrations/` の設定を反映します。家族の在庫やメンバー情報は、公開後にアプリから登録します。

4. Supabaseの **Connect** を開き、**Project URL** と **Publishable key** を確認します。

### 2. GitHub Pagesを使えるようにする

1. GitHubでこのアプリ用の公開リポジトリを用意し、コードを `main` に置きます。
2. リポジトリの **Settings → Secrets and variables → Actions → Variables** に、次の二つを登録します。

   - `VITE_SUPABASE_URL` に **Project URL**
   - `VITE_SUPABASE_PUBLISHABLE_KEY` に **Publishable key**。`sb_publishable_` で始まるキーです。

   この二つは画面を開く人のブラウザーにも届きます。**Secret key、`service_role` キー、データベースのパスワードは登録しないでください。**

3. **Settings → Pages** を開き、**Source** に **GitHub Actions** を選びます。
4. **Actions → Deploy to GitHub Pages → Run workflow** で `main` の公開を始めます。テストとビルドが通ると、公開先のリンクが表示されます。

### 3. 家族を招待する

公開したアプリを開いて、世帯を作ります。
世帯の管理者は「設定」画面から「家族を招待する」を押します。
家族はQRコードを読むか、受け取ったリンクを開き、表示名を入力します。
招待は7日以内に1回使えます。

### 4. 自分の端末を追加する

今使っている端末の「設定」画面で「自分の端末を追加」を押します。
追加する端末でQRコードを読むか、リンクを開き、「この端末を追加する」を押します。
同じ表示名と権限で使えます。リンクは10分以内に1回使えます。
「使っている端末」から、使わなくなった端末を外せます。
管理者は「参加している人」で家族の名前を確認し、「端末を追加」からその人の追加用QRコードやリンクを出せます。

以前の端末をすべて使えなくなった場合は、管理者は復旧コードを使います。
家族のメンバーは、管理者から再招待を受けます。

### 5. 名前を変更する

「設定」の「名前の設定」から、自分の表示名を変更できます。
世帯の名前は管理者が変更できます。
変更前と変更後の名前は「記録と集計」で確認できます。

## 注文済みと届いた数

「買い足し」から「注文済みにする」を押すと、在庫画面にも「注文済み」が表示されます。
届いたら「届いた」を押します。設定されている1回分の数を在庫に追加し、注文済みの表示を消します。
「記録と集計」の「記録」で、いつ誰が「注文済み」や「届いた」を記録したかを確認できます。
「集計」の全体表示では、購入額に占める商品ごとの割合を円グラフで見られます。

## 写真で商品を登録する

「商品を追加」で「カメラを開く」を押し、商品の表が見えたら「写真を撮る」を押します。
「写真ファイルを選ぶ」から、撮ってある写真も使えます。写真の文字はブラウザー内で読み取ります。
初回は日本語の読み取りに使うデータの読み込みに時間がかかります。
読み取った候補を選び、商品名と数え方を確認してから登録します。

「AIで調べる」を押すと、その写真をCloudflareに送ります。
Cloudflare Workers AIの無料プランで動作します。上限に達したときも、写真から読み取った文字や手入力で続けられます。

別の環境に公開する場合は、Workers Freeで `worker/wrangler.jsonc` を使い、公開元とSupabaseの公開設定を渡します。

- `APP_ORIGIN` は公開ページのオリジン。例は `https://example.github.io` です。
- `SUPABASE_URL` と `SUPABASE_PUBLISHABLE_KEY` は同じプロジェクトの公開設定です。
- GitHubのActions変数 `VITE_PHOTO_AI_URL` にWorkerのURLに `/recognize` を足した値を設定します。

## 買った金額と集計

「買った」を押すと、その場で在庫が1つ増えます。「使った」を押すと、1つ減ります。
セットで買う商品は「商品を追加」や商品の「設定」で、一回買うと増える数を設定できます。
「いつもの値段」を入れると、買ったときにその値段も記録します。6ロール入りなら、6ロール入り1セットの値段を入れます。

「商品を追加」の左にある「まとめて記録」では、登録済みの商品を選び、買った分や使った分を一度に記録できます。
買った分はセットの数で、使った分は在庫の数え方で入力します。

「記録と集計」の「集計」を開くと、全体の購入額と商品ごとの買った数・使った数を見られます。
今日までの1か月・半年・1年、指定した日からの期間、開始日と終了日の直接指定から選べます。
商品を一つ選ぶと、1つあたりの平均額も見られます。
購入や使用をまちがえたときは、「記録と集計」の「記録」から取り消します。商品名と在庫の変化を確かめてから、取り消しを確定できます。
「記録を絞る」では、期間、商品、記録した人、「買った」「使った」などの種類を組み合わせて選べます。

## しばらく使わない商品

商品の「設定」から「アーカイブする」を選ぶと、在庫一覧と買い足し一覧から外れます。在庫数とこれまでの記録は残ります。
また使うときは、在庫画面の「アーカイブ」から商品を戻せます。

## 参考資料

- [家庭の在庫管理アプリの要件定義](docs/specs/2026-12-05-home-inventory.md)
- [写真登録と購入額の追加要件](docs/specs/2026-12-05-photo-and-cost-summary.md)
- [GitHub Pagesの公開設定](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
- [Supabaseの匿名サインイン](https://supabase.com/docs/guides/auth/auth-anonymous)
- [Supabaseの公開用キー](https://supabase.com/docs/guides/getting-started/api-keys)
