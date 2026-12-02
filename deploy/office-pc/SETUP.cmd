@echo off
rem Dunyo Taxi: double-click this to set up the phone bridge computer.
rem Windows will ask for permission: click "Yes".
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"%~dp0setup.ps1\"'"
