@echo off
title IdentityChain - serveur local
cd /d "%~dp0frontend"
echo.
echo  IdentityChain : la DApp est servie sur http://localhost:8080
echo  Laissez cette fenetre ouverte pendant l'utilisation. Fermez-la pour arreter.
echo.
start "" http://localhost:8080
where python >nul 2>nul && (python -m http.server 8080 & goto :eof)
where py >nul 2>nul && (py -m http.server 8080 & goto :eof)
where npx >nul 2>nul && (npx --yes serve . -l 8080 & goto :eof)
echo  Ni Python ni Node.js n'ont ete trouves. Installez Python (python.org) puis relancez.
pause
