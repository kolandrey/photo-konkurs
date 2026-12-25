// Адрес сервера конкурса (Cloudflare Worker, код в папке server/).
// Если адрес пустой, сайт работает в ДЕМО-режиме: данные хранятся только
// в этом браузере (пароль администратора в демо: admin).
window.CONTEST_CONFIG = {
  apiUrl: 'https://photo-konkurs.kolandrey.workers.dev',
};
