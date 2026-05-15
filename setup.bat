@echo off
chcp 65001 >nul
title Bot Danh Cau - Setup

echo ==========================================
echo    BOT DANH CAU - TU DONG SETUP
echo ==========================================
echo.

:: Kiem tra Node.js
echo [1/6] Kiem tra Node.js...
node --version >nul 2>&1
if %errorlevel% neq 0 (
    echo [LOI] Node.js chua duoc cai dat!
    echo Vui long tai va cai Node.js tai: https://nodejs.org
    echo Chon phien ban LTS, sau do chay lai file nay.
    pause
    exit /b 1
)
for /f "tokens=*" %%v in ('node --version') do echo [OK] Node.js %%v da san sang

:: Kiem tra npm
echo.
echo [2/6] Kiem tra npm...
npm --version >nul 2>&1
if %errorlevel% neq 0 (
    echo [LOI] npm khong tim thay!
    pause
    exit /b 1
)
for /f "tokens=*" %%v in ('npm --version') do echo [OK] npm %%v da san sang

:: Cai PM2
echo.
echo [3/6] Cai dat PM2...
pm2 --version >nul 2>&1
if %errorlevel% neq 0 (
    echo Dang cai PM2...
    npm install -g pm2
    npm install -g pm2-windows-startup
    if %errorlevel% neq 0 (
        echo [LOI] Khong the cai PM2!
        pause
        exit /b 1
    )
    echo [OK] PM2 da duoc cai dat
) else (
    for /f "tokens=*" %%v in ('pm2 --version') do echo [OK] PM2 %%v da co san
)

:: Kiem tra file .env
echo.
echo [4/6] Kiem tra file .env...
if not exist ".env" (
    echo [CANH BAO] Khong tim thay file .env!
    echo.
    echo Tao file .env...
    echo # Cau hinh Bot Danh Cau > .env
    echo BOT_TOKEN=NHAP_TOKEN_BOT_CUA_BAN_VAO_DAY >> .env
    echo ADMIN_IDS=NHAP_TELEGRAM_ID_ADMIN >> .env
    echo DB_PATH=./data/badminton.db >> .env
    echo TIMEZONE=Asia/Ho_Chi_Minh >> .env
    echo # GROUP_CHAT_ID=NHAP_ID_NHOM_TELEGRAM_NEU_CO >> .env
    echo.
    echo [!!] File .env da duoc tao. Mo file .env va dien BOT_TOKEN truoc khi tiep tuc!
    echo.
    start notepad .env
    pause
    echo Nhan Enter de tiep tuc sau khi da dien BOT_TOKEN...
    pause >nul
) else (
    echo [OK] File .env ton tai
)

:: Tao thu muc can thiet
echo.
echo [5/6] Chuan bi thu muc...
if not exist "data" mkdir data
if not exist "logs" mkdir logs
echo [OK] Thu muc data\ va logs\ san sang

:: Cai dependencies va build
echo.
echo [6/6] Cai dependencies va build TypeScript...
echo Dang chay npm install...
npm install
if %errorlevel% neq 0 (
    echo [LOI] npm install that bai!
    pause
    exit /b 1
)

echo Dang build TypeScript...
npm run build
if %errorlevel% neq 0 (
    echo [LOI] Build TypeScript that bai! Kiem tra lai code.
    pause
    exit /b 1
)
echo [OK] Build thanh cong

:: Chay bot
echo.
echo ==========================================
echo    CHAY BOT VOI PM2
echo ==========================================
pm2 stop bot-danh-cau >nul 2>&1
pm2 delete bot-danh-cau >nul 2>&1
pm2 start ecosystem.config.js
pm2 save

:: Cai startup Windows
echo.
echo Cau hinh tu dong chay khi Windows khoi dong...
pm2-startup install >nul 2>&1

echo.
echo ==========================================
echo [THANH CONG] Bot da duoc chay!
echo.
echo Cac lenh quan ly bot:
echo   pm2 status          - Xem trang thai
echo   pm2 logs            - Xem log realtime
echo   pm2 restart bot-danh-cau  - Khoi dong lai
echo   pm2 stop bot-danh-cau     - Dung bot
echo ==========================================
echo.
pause
