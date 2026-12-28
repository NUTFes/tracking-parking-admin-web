# Tracking-Parking — Admin Web (tracking-parking-admin-web)

React + Vite + MUI 製の管理コンソール。駐車場・エッジデバイスの登録／編集／削除、
デバイス再起動コマンドの発行など、操作系の機能をまとめて持つ。ユーザー認証で保護されており、
不特定多数に公開する [web](https://github.com/NUTFes/tracking-parking-web)（空き状況の閲覧のみ）
とは別サービスに分けている。

駐車台数のリセット（実車確認とのズレの補正）もここから行う。手動での増減は
[web](https://github.com/NUTFes/tracking-parking-web)側の一般ユーザー機能。

[tracking-parking-center](https://github.com/NUTFes/tracking-parking-center) から
`services/admin-web` としてcloneして使う想定（プロジェクト全体のセットアップ手順・
管理者アカウントの許可リスト管理方法はそちらを参照）。

## フロントエンド開発

```bash
npm install
npm run dev -- --port 5174   # vite.config.tsのデフォルト5173との混同に注意し--portを指定
npm run build                 # 型チェック + 本番ビルド
```

`web` とは別々の Vite プロジェクトで、`src/api` 配下のAPIクライアントなどのコードは
意図的に重複させている（2画面だけの規模でモノレポの共有パッケージ化をするほどではないため）。
API のレスポンス型を変更した場合は `web` 側にも反映すること。

## 認証（クライアント側の実装）

ログインはパスワードではなくGoogle Sign-In（`@react-oauth/google` の `<GoogleLogin>`）で行う。
サーバー側のIDトークン検証・許可リスト照合ロジックは
[api リポジトリ](https://github.com/NUTFes/tracking-parking-api) 側にある。ここではフロントエンド
（`src/auth/AuthContext.tsx`・`src/auth/LoginForm.tsx`・`src/api/client.ts`）が担う部分だけ説明する。

- `<GoogleLogin>` から取得したIDトークン（`credentialResponse.credential`）を
  `POST /api/v1/auth/google` に送るだけで、以降は従来どおりのAT/RTセッション:
- アクセストークン（AT）は **メモリ上（JSのモジュール変数）にのみ保持**し、localStorageや
  Cookieなど永続化できる場所には一切書き込まない。ページをリロードするとATは消える。
- ページを開いたとき、フロントエンドはATを持っていない（メモリがリセットされている）ため、
  まず `POST /api/v1/auth/refresh` をCookie任せで呼び、有効なリフレッシュトークンがあれば
  ATを再発行してログイン状態を復元する（サイレントログイン）。無効/失効していればログイン
  画面（Google Sign-Inボタン）を表示する。
- 通常のAPIリクエストがAT切れで401になった場合、フロントエンドが自動的に一度だけ
  `/auth/refresh` を呼んでATを取り直し、元のリクエストをリトライする（`src/api/client.ts`）。
- 許可リストにないGoogleアカウントでログインしようとした場合、Google認証自体は成功するが
  `POST /auth/google` が401を返すので、その旨のエラーメッセージを表示する（`useLoginForm`）。

### 共通認証（Keycloak）でのログイン

ビルド時に `VITE_KC_PUBLIC_URL`（KeycloakのURL）を設定すると、ログインがNUTMEG共通認証基盤
（Keycloak）に切り替わる。未設定なら上の説明のとおりに動く。APIの `KC_PUBLIC_URL` と同時に切り替えること。

- `src/auth/keycloak.ts` が [keycloak-js](https://www.keycloak.org/securing-apps/javascript-adapter) を
  まとめて扱う。未設定なら `keycloakLogin` が `null` になり、他のファイルはそれで処理を分ける。
- AT/RTのセッションは使わず、KeycloakのIDトークンをATとしてそのまま送る（保持するのは今までどおり
  メモリ上のみ）。ページを開いたときはリフレッシュトークンのCookieの代わりにKeycloakのログイン状態を
  確かめる。確認には見えないiframe（`public/silent-check-sso.html`）を使い、サードパーティCookieを
  使えないブラウザでは代わりにKeycloakへ一度移動して戻ってくる。
- 401になったら `/auth/refresh` の代わりにKeycloakで更新し、元のリクエストをリトライする。更新を
  拒否されたら（他のプロダクトでのログアウト、アカウントの無効化など）ログイン画面に戻る。Keycloakに届かない
  だけなら、ログインしたまま理由を表示する。
- 許可リストにないアカウントはKeycloakへのログイン自体はできるので、`GET /auth/me` が403を返した時点で
  その旨を表示し、「別のアカウントを使う」を出す。
- ログアウトするとKeycloakからもログアウトするので、他のNUTFesのプロダクトも使えなくなる。
- KeycloakのクライアントIDは `trapa-admin`。戻り先のURLとして、公開URLの `/` と
  `/silent-check-sso.html` の2つを登録しておく（完全一致で比べられる）。

## License

MIT License. 詳細は [LICENSE](LICENSE) を参照。
