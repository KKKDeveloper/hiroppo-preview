// 接続先の設定。Apps Script を「ウェブアプリ」として公開したURLと、GoogleログインのクライアントIDを入れる。
// どちらも公開されて困る値ではない（URLは画面から必ず見える。クライアントIDも画面に埋め込む前提の値）。
window.HIROPPO_CONFIG = {
  apiUrl: 'https://script.google.com/macros/s/AKfycbxiV18VtgFxavNmYUaTIAnpinbLoXi-TB-CLd1vGouA39jafjGJIVsAplK8h_UmeEENow/exec',          // 例: https://script.google.com/macros/s/xxxxxxxx/exec
  googleClientId: '',  // 例: 1234567890-xxxx.apps.googleusercontent.com（空ならGoogleログインを出さない）
};
