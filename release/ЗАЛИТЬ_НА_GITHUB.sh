#!/bin/bash
# Заливка репозитория на GitHub по SSH-ключу из /home/user/.ssh/github_deploy
#
#   bash release/ЗАЛИТЬ_НА_GITHUB.sh ВАШ_ЛОГИН/chelyabinsk-3d
#
# Что нужно заранее (30 секунд):
#   1) репозиторий создан на github.com (пустой, без README);
#   2) публичный ключ из /home/user/.ssh/github_deploy.pub добавлен:
#      либо Settings → SSH and GPG keys → New SSH key (доступ ко всем вашим репозиториям),
#      либо в репозитории Settings → Deploy keys → Add deploy key + галочка «Allow write access».
set -e
REPO="${1:?укажите owner/repo, например ivan/chelyabinsk-3d}"
cd "$(dirname "$0")/.."

KEY=/home/user/.ssh/github_deploy
[ -f "$KEY" ] || { echo "нет ключа $KEY"; exit 1; }

export GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15"

git remote remove origin 2>/dev/null || true
git remote add origin "git@github.com:${REPO}.git"

echo "→ ветка: $(git branch --show-current), коммитов: $(git rev-list --count HEAD), файлов: $(git ls-files | wc -l)"
echo "→ пробую ssh git@github.com…"
if ssh -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -T git@github.com 2>&1 | grep -qi "successfully authenticated"; then
  echo "  доступ к GitHub есть"
else
  echo "  ! GitHub не принял ключ — проверьте, что публичный ключ добавлен в аккаунт/репозиторий"
fi

if git push -u origin main; then
  echo "готово: https://github.com/${REPO}"
else
  echo "→ порт 22 не пропустил, пробую ssh.github.com:443…"
  git remote set-url origin "ssh://git@ssh.github.com:443/${REPO}.git"
  git push -u origin main
  echo "готово (через 443): https://github.com/${REPO}"
fi

echo
echo "Дальше: Settings → Pages → Source: GitHub Actions."
echo "Карта будет тут: https://$(echo "$REPO" | cut -d/ -f1).github.io/$(echo "$REPO" | cut -d/ -f2)/"
