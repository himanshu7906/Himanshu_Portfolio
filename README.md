# Himanshu Kashyap — Portfolio

A dependency-free, single-file portfolio in a light "Sofyrus" theme (navy ink on near-white,
blue + green accents), real photography, a typing hero, scroll reveals, count-up stats and
restrained motion. No build step — plain static files, ideal for GitHub Pages.

## Files
```
index.html                  the whole site (HTML + CSS + JS inlined)
assets/resume.pdf           your résumé (the "Résumé" button links here)
assets/photos/about.jpg     hero workspace photo
assets/photos/fintech.jpg   experience / fintech photo
assets/photos/ai.jpg        GenAI band photo
assets/thumbs/*.svg         6 project thumbnails
```

## Data — live from your GitHub
Project names, descriptions and **Source links point to the real repos** on
`github.com/himanshu7906` (reins, MediSync, Nest-Auth-Microservices, Agent-Squad,
Mock_Interview_App, VulnRadar, and more). Certificates link to your LinkedIn
certifications page.

## Deploy to GitHub Pages

This repo already has Pages enabled and served from the **`gh-pages` branch** (root),
live at `https://himanshu7906.github.io/Himanshu_Portfolio/`. So the site files must be
published to `gh-pages` — publishing to `main` will NOT update the live page.

> ⚠️ Auth: you must be logged in to git/`gh` as **himanshu7906** (the account that owns the
> repo). Check with `gh auth status`; switch with `gh auth login` if it shows another account.

### One-shot publish (PowerShell)
From the folder that contains `index.html` and `assets/`, run `deploy.ps1`. It clones the
repo, replaces the `gh-pages` contents with these files, commits and pushes.

```powershell
./deploy.ps1
```

### Manual equivalent
```powershell
$tmp = Join-Path $env:TEMP "hp_deploy"; Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
gh repo clone himanshu7906/Himanshu_Portfolio $tmp -- -b gh-pages
Get-ChildItem $tmp -Force | Where-Object Name -ne '.git' | Remove-Item -Recurse -Force
Copy-Item index.html,README.md,assets $tmp -Recurse
Set-Location $tmp
git add -A
git commit -m "Redesign portfolio: light Sofyrus theme"
git push origin gh-pages
```
Pages rebuilds in ~1 minute. No `.nojekyll` or config needed — plain static files.
