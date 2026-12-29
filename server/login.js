(function () {
  'use strict';
  var form = document.getElementById('login-form');
  if (!form || !window.fetch) return;
  var message = document.getElementById('login-result');
  var button = form.querySelector('button[type="submit"]');
  var csrf = form.querySelector('input[name="csrf"]');
  function show(text, error) {
    message.className = 'notice ' + (error ? 'warn' : 'neutral');
    message.textContent = text;
  }
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    show('Проверяем логин и пароль…', false);
    fetch('/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {'Content-Type': 'application/json', 'X-Harledy-Login': csrf.value},
      body: JSON.stringify({username: form.elements.username.value, password: form.elements.password.value})
    }).then(function (response) {
      return response.json().then(function (data) {
        if (data.csrf) csrf.value = data.csrf;
        if (!response.ok || !data.ok) throw new Error(data.error || 'Не удалось войти.');
        return fetch('/api/status', {credentials: 'same-origin', cache: 'no-store'}).then(function (check) {
          if (!check.ok) throw new Error('Пароль принят, но браузер не сохранил сессию. Разреши cookies для этого сайта.');
          window.location.replace('/');
        });
      });
    }).catch(function (error) {
      show(error.message || 'Ошибка соединения. Повтори вход.', true);
      button.disabled = false;
    });
  });
}());
