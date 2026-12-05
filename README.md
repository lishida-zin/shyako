# 家庭の在庫管理

食品や日用品を、家族でいっしょに管理します。
スマホで「買った」「使った」を記録すると、のこりの数や買い足す物が分かります。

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
世帯の管理者がアプリ内で招待リンクを発行します。
家族はリンクを開いて表示名を入力すると参加できます。

日常の在庫管理や招待はアプリ内で行います。
機種変更で参加情報が消えた場合は、世帯の管理者から再招待を受けます。

## 参考資料

- [家庭の在庫管理アプリの要件定義](docs/specs/2026-12-05-home-inventory.md)
- [GitHub Pagesの公開設定](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
- [Supabaseの匿名サインイン](https://supabase.com/docs/guides/auth/auth-anonymous)
- [Supabaseの公開用キー](https://supabase.com/docs/guides/getting-started/api-keys)
