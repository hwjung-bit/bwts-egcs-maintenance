@echo off
rem Weekday 07:15: sync ship status with open repairs (claude -p judge). Task: StatusSync
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
python status_sync.py >> "%~dp0out\status_sync.log" 2>&1
