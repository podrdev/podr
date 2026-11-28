@echo off
rem Builds podr with the C# compiler that ships with Windows (.NET Framework 4.x).
rem Nothing to install. Output: dist\podr.exe and dist\podrw.exe
setlocal
cd /d "%~dp0"

set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo Could not find the .NET Framework C# compiler under %WINDIR%\Microsoft.NET.
  exit /b 1
)

if not exist dist mkdir dist

set REFS=/r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll
set RES=/resource:index.html,ui/index.html /resource:style.css,ui/style.css /resource:app.js,ui/app.js /resource:demo.js,ui/demo.js /resource:diff.js,ui/diff.js /resource:commitmsg.js,ui/commitmsg.js /resource:favicon.svg,ui/favicon.svg
set OPTS=/nologo /optimize+ /warn:3 /platform:anycpu /win32icon:podr.ico %REFS% %RES%

rem podr.exe: console program (podr diff, podr version, and launching the app)
"%CSC%" %OPTS% /target:exe /out:dist\podr.exe *.cs
if errorlevel 1 exit /b 1

rem podrw.exe: the app itself, with no console window
"%CSC%" %OPTS% /target:winexe /out:dist\podrw.exe *.cs
if errorlevel 1 exit /b 1

echo Built dist\podr.exe and dist\podrw.exe
