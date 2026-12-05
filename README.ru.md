<p align="center">
  <img src="docs/images/logo.svg" alt="Factorio Control Center">
</p>

<p align="center">
  <a href="https://github.com/LouisFahrenheit/Factorio-Control-Center/releases"><img src="https://img.shields.io/github/v/release/LouisFahrenheit/Factorio-Control-Center?color=ff8c00&label=%D0%A0%D0%B5%D0%BB%D0%B8%D0%B7" alt="Последний релиз"></a> &nbsp;
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-24-339933?logo=node.js&logoColor=white" alt="Node.js 24"></a> &nbsp;
  <a href="LICENSE"><img src="https://img.shields.io/badge/%D0%9B%D0%B8%D1%86%D0%B5%D0%BD%D0%B7%D0%B8%D1%8F-MIT-blue.svg" alt="Лицензия MIT"></a> &nbsp;
  <a href="https://github.com/LouisFahrenheit/Factorio-Control-Center/wiki/Home-RU"><img src="https://img.shields.io/badge/%D0%94%D0%BE%D0%BA%D1%83%D0%BC%D0%B5%D0%BD%D1%82%D0%B0%D1%86%D0%B8%D1%8F-Wiki-blueviolet" alt="Документация Wiki"></a>
</p>

Веб-панель для управления серверами Factorio. Ставится на ПК или VPS: добавляете серверы и управляете всем из одного места.

> [!IMPORTANT]
> **Дисклеймер:** Factorio Control Center - неофициальный open-source проект. Он не связан с Wube Software, не спонсируется и не одобрен ею. Factorio является зарегистрированным товарным знаком Wube Software Ltd.

<p align="center">
  <img src="docs/images/01_server_list.png" width="49%">
  <img src="docs/images/02_server_control.png" width="49%">
  <img src="docs/images/03_mods.png" width="49%">
  <img src="docs/images/04_map_generator.png" width="49%">
</p>

<p align="center">
  <a href="README.md"><img src="docs/images/badge_en.svg" alt="English"></a> &nbsp;
  <a href="https://github.com/LouisFahrenheit/Factorio-Control-Center/wiki/Translating-App-RU"><img src="docs/images/badge_translate_ru.svg" alt="Помочь с переводом"></a>
</p>

<h2 id="features"><img src="docs/images/features_banner.svg" alt="FCC Features"></h2>

- Управление несколькими серверами Factorio в одной панели с автоматической настройкой
- Запуск, остановка, перезапуск, живой лог и встроенная RCON-консоль
- Обновление Factorio через официальный API и защита серверов и модов от случайных обновлений
- Загрузка, скачивание, переименование, копирование и удаление сохранений
- Встроенный генератор карты с интерактивным превью, настройками и пресетами
- Поиск и установка модов с портала, загрузка с диска и импорт списка модов из сохранения
- Автоматическая проверка зависимостей и совместимости версий, с предупреждениями и быстрым отключением проблемных модов
- Редактирование настроек модов и настроек сервера прямо в интерфейсе
- Каталог RCON-команд и редактор
- Упаковка и передача сборок через модпаки `.fcc` (с поддержкой симлинков)
- Список игроков онлайн, лог чата, объявления, а также баны, админы и белые списки (общие для всех серверов или отдельные)
- Еженедельные обновления сервера и модов по расписанию и уведомления в Telegram, Discord или кастомные Webhooks
- Доступ по ролям с правами по серверам и вкладкам, плюс двухфакторная аутентификация (TOTP)
- Публичная страница со статусом серверов и скачиванием нужных модов
- Полный интерфейс для ПК и упрощённый для телефона, русский и английский язык, несколько тёмных тем

---

<h2 id="quick-start"><img src="docs/images/quickstart_banner.svg" alt="FCC Quick Start"></h2>

Подробные инструкции по установке, настройке автозапуска и развертыванию в Docker доступны в [документации](https://github.com/LouisFahrenheit/Factorio-Control-Center/wiki/Installation-Guide-RU).

### Windows
1. Скачайте [factorio-control-center-win.zip](https://github.com/LouisFahrenheit/Factorio-Control-Center/releases/latest/download/factorio-control-center-win.zip).
2. Распакуйте архив и запустите **`Start.bat`**.
3. Выберите пункт **`1. Start panel`** и откройте `http://127.0.0.1:8080/` в браузере.

### Linux
```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/LouisFahrenheit/Factorio-Control-Center/main/install.sh)"
```

### Docker
```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/LouisFahrenheit/Factorio-Control-Center/main/install-docker.sh)"
```