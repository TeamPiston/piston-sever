@echo off
rem Piston printer tunnel: run on a laptop on the printer-room Wi-Fi. Reconnects when the link drops.
rem 7130 -> printer API (Moonraker), 7131 -> printer web (webcam).
set PRINTER_IP=192.168.1.112
:loop
echo [%date% %time%] connecting to Piston server... (keep this window open)
ssh -N -i "%USERPROFILE%\.ssh\piston_relay" -p 24148 -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -R 172.17.0.1:7130:%PRINTER_IP%:7125 -R 172.17.0.1:7131:%PRINTER_IP%:80 printer-relay@ssh.gsmsv.site
echo [%date% %time%] disconnected. retrying in 10 seconds...
timeout /t 10 /nobreak >nul
goto loop
