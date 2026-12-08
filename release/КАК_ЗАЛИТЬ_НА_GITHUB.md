# Как залить проект на GitHub (и получить ссылку с PWA)

> **Уже сделано:** репозиторий <https://github.com/Egzy164rus/Tralsim->, ветка `main` (код) и
> `gh-pages` (собранная карта), карта живёт на <https://egzy164rus.github.io/Tralsim-/>.
> Деплой автоматический: пуш в `main` → workflow «Публикация на GitHub Pages» → ветка `gh-pages`.
> В настройках стоит **Settings → Pages → Source: Deploy from a branch → `gh-pages` → `/ (root)`**.
> Ниже — та же инструкция с нуля, если понадобится новый репозиторий.

Репозиторий уже подготовлен: `git init`, ветка `main`, один коммит, 131 файл, 45 МБ.
Внутри `.gitignore` уже исключено лишнее (сборки `release/*.zip`, сырые выгрузки OSM, тайл высот),
а в `.github/workflows/` лежат два готовых workflow: **публикация на Pages** и **прогон тестов**.

---

## 0. Что загрузится

| Что | Объём | Зачем |
|---|---|---|
| `web/` | 42 МБ | сама карта: код, `map.json`, `map_north.json`, `map_ne.json`, `map_se.json`, `terrain.json`, 59 текстур, vendor (Three.js r160) |
| `scripts/` | 0,3 МБ | выгрузка OSM, сборка слоёв, текстуры, тесты, сервер |
| `release/*.md` + `screens/` | ~2 МБ | документация и скриншоты |
| `.github/workflows/` | — | Pages + тесты |

Не попадают (и это правильно): `release/web3d_viewer.zip`, `release/godot_kurchatovsky.zip`,
`data/*_raw.json`, `data/N55E061.hgt.gz` — всё это пересобирается скриптами.

---

## 1. Создать репозиторий

1. Открыть <https://github.com/new>.
2. **Repository name:** `chelyabinsk-3d` (или любое).
3. Видимость: **Public** (для бесплатных Pages) — тогда карта будет доступна всем.
4. **Не** ставить галочки «Add a README», «Add .gitignore», «Choose a license» — они уже есть в проекте.
5. Нажать **Create repository**.

## 1а. Самый быстрый путь (SSH-ключ, без паролей и токенов)

Ключ уже сгенерирован в песочнице, нужен только публичный ключ:

```bash
cat /home/user/.ssh/github_deploy.pub
```

1. Вставить этот публичный ключ в GitHub: **Settings → SSH and GPG keys → New SSH key**
   (или в репозиторий: **Settings → Deploy keys → Add deploy key** + «Allow write access»).
2. Создать пустой репозиторий (`github.com/new`, без README и лицензии).
3. Залить одной командой:

```bash
cd /home/user/citymap
bash release/ЗАЛИТЬ_НА_GITHUB.sh ВАШ_ЛОГИН/chelyabinsk-3d
```

Скрипт сам добавит remote, проверит доступ и, если порт 22 закрыт, переключится на `ssh.github.com:443`.
Приватный ключ лежит в песочнице (`/home/user/.ssh/github_deploy`) — после заливки его можно отозвать
в GitHub (Settings → SSH keys → Delete), на код это не влияет.

## 2. Запушить вручную (проект уже в рабочей папке `/home/user/citymap`)

Вариант HTTPS (GitHub спросит логин и **Personal Access Token** вместо пароля —
токен: Settings → Developer settings → Personal access tokens → Fine-grained, права `Contents: Read and write`):

```bash
cd /home/user/citymap
git remote add origin https://github.com/ВАШ_ЛОГИН/chelyabinsk-3d.git
git push -u origin main
```

Вариант SSH (если ключ уже добавлен в GitHub):

```bash
cd /home/user/citymap
git remote add origin git@github.com:ВАШ_ЛОГИН/chelyabinsk-3d.git
git push -u origin main
```

Проверка, что теги и ветка на месте:

```bash
git remote -v
git log --oneline -1
```

## 3. Включить GitHub Pages (это даёт ссылку с PWA)

1. В репозитории: **Settings → Pages**.
2. **Source:** «Deploy from a branch», ветка **`gh-pages`**, папка **`/ (root)`** — эту ветку
   создаёт workflow сам при первом пуше. (Вариант «GitHub Actions» тоже поддерживается
   запасным job-ом в `pages.yml`, но с веткой проще: не зависит от прав токена.)
3. Открыть вкладку **Actions** — workflow «Публикация на GitHub Pages» пойдёт сам после пуша
   (или запустить вручную: Actions → нужный workflow → Run workflow).
4. Через 1–2 минуты карта будет здесь:

```
https://ВАШ_ЛОГИН.github.io/chelyabinsk-3d/
```

Ссылка вида `?drive=1` включает режим вождения, `?q=se` — район ЧМК, `?debug=1` — логи сборки:

```
https://ВАШ_ЛОГИН.github.io/chelyabinsk-3d/?drive=1
```

## 4. Проверить, что PWA ставится

1. Открыть ссылку Pages в Chrome (или на телефоне).
2. **DevTools → Application**: должны быть Manifest (иконка троллейбуса, `Челябинск 3D`) и
   активированный Service Worker `chelyabinsk-3d-v2`.
3. В панели карты — кнопки **«Установить приложение»** и **«Скачать офлайн»**.
4. Проверка офлайна: DevTools → Network → Offline → перезагрузить страницу, карта должна открыться из кэша.

## 5. Если что-то пошло не так

| Симптом | Причина и что делать |
|---|---|
| `remote: Support for password authentication was removed` | вместо пароля нужен Personal Access Token (см. шаг 2) |
| Pages отдал 404 | в Settings → Pages не выбран источник «GitHub Actions», либо workflow упал — смотреть лог в Actions |
| Карта открылась, но пустая | не загрузился `map.json`: откройте консоль, проверьте путь (все пути относительные, работает и в подпапке) |
| Service worker «старый» | обновите `VERSION` в `web/sw.js` — новая версия кэша подхватится при следующем визите |
| Хочется свой домен | Settings → Pages → Custom domain → записать домен в `web/CNAME` |

## 6. Лицензии при публикации

- Код — **MIT** (`LICENSE`), менять нельзя убрать копирайт.
- Данные карты — **© OpenStreetMap contributors, ODbL 1.0**: атрибуция обязательна,
  в интерфейсе она уже есть (строка «OSM · ODbL» в панели).
- Высоты — SRTM (public domain, тайлы Mapzen elevation-tiles-prod).
