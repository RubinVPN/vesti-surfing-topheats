# Данные TopHeats для vesti-surfing.ru

Каждые 10 минут GitHub Actions забирает соревнования и результаты из [TopHeats API](https://help.topheats.ru/integrations/connecting-api-v1/) и публикует их на GitHub Pages. Сайт читает готовые файлы:

- `events.json` — список соревнований с датами, статусом, обложкой и призёрами
- `results/<id>.json` — полные результаты соревнования по группам

Ключ TopHeats хранится только в секрете репозитория `TOPHEATS_KEY` (Settings → Secrets and variables → Actions). В коде и в данных его нет.

## Как отключить TopHeats на сайте

В Тильде: Потоки → «Соревнования» → настройки потока → описание. Первая строка `TopHeats: вкл` — замените на `TopHeats: выкл`. Сайт сразу перестанет показывать события и результаты TopHeats, без переопубликации страниц.

Чтобы остановить и сам сбор: Actions → Sync TopHeats → «…» → Disable workflow.

## Как скрыть лишнее событие

- Точечно на сайте: заведите в потоке запись с этим «ID в TopHeats» и отметьте «Скрыть на сайте».
- Навсегда в данных: добавьте ID в `hide_ids` в `config.json`. Там же слова-исключения (`hide_words`) и организаторы (`hide_organisers`).
- Событие отмечено как международное: добавьте ID в `international_ids`.

## Как перенести на свой аккаунт GitHub

1. Settings → General → Danger Zone → Transfer ownership — на свой аккаунт.
2. Заново задайте секрет `TOPHEATS_KEY` и включите Pages: Settings → Pages → Source: GitHub Actions.
3. Запустите Actions → Sync TopHeats → Run workflow.
4. В Тильде во второй строке описания потока «Соревнования» поменяйте адрес данных на новый: `https://<аккаунт>.github.io/vesti-surfing-topheats/`.
