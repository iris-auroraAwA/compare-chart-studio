'use strict';

const { app, BrowserWindow, shell, dialog, Menu, session, Notification } = require('electron');
const path = require('path');
const { startServer } = require('./app/server.js');

const isMac = process.platform === 'darwin';
let mainWindow = null;
let httpServer = null;
let serverUrl = '';

function setupMenu() {
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }
  // macOS 需要应用菜单与编辑菜单，否则 Cmd+C / Cmd+V / Cmd+Q 不可用
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about', label: '关于对比图工坊' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏对比图工坊' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出对比图工坊' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { type: 'separator' },
        { role: 'front', label: '前置全部窗口' }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId('com.workbuddy.comparechart');

    try {
      const res = await startServer(8787, 0, { quiet: true, openBrowser: false });
      httpServer = res.server;
      serverUrl = res.url;
    } catch (err) {
      dialog.showErrorBox('对比图工坊', '本地服务启动失败：' + (err && err.message ? err.message : err));
      app.quit();
      return;
    }

    setupMenu();

    // 导出 PNG / JSON 时弹出系统「另存为」窗口
    session.defaultSession.on('will-download', (event, item) => {
      const fileName = item.getFilename() || '对比图工坊导出.png';
      const isJson = /\.json$/i.test(fileName);
      const filters = isJson
        ? [{ name: 'JSON 配置', extensions: ['json'] }]
        : [{ name: 'PNG 图片', extensions: ['png'] }];
      let savePath = '';
      const autoDir = process.env.CCS_TEST_SAVE_DIR;
      if (autoDir) {
        savePath = path.join(autoDir, fileName);
      } else {
        try {
          savePath = dialog.showSaveDialogSync(mainWindow, {
            title: isJson ? '导出配置' : '导出对比图',
            defaultPath: path.join(app.getPath('downloads'), fileName),
            filters: filters
          });
        } catch (e) { savePath = ''; }
      }
      if (!savePath) {
        item.cancel();
        return;
      }
      item.setSavePath(savePath);
      item.once('done', (e, state) => {
        if (state === 'completed') {
          try {
            if (Notification.isSupported()) {
              new Notification({ title: '对比图工坊', body: '已导出到：' + savePath }).show();
            }
          } catch (err) {}
        }
      });
    });

    mainWindow = new BrowserWindow({
      width: 1440,
      height: 920,
      minWidth: 1080,
      minHeight: 720,
      backgroundColor: '#E9EEF5',
      title: '对比图工坊',
      icon: path.join(__dirname, isMac ? 'icon.png' : 'icon.ico'),
      show: false,
      autoHideMenuBar: !isMac,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false
      }
    });

    mainWindow.once('ready-to-show', () => {
      if (mainWindow) mainWindow.show();
    });

    mainWindow.on('closed', () => { mainWindow = null; });

    // 外部链接（如数据来源）用系统默认浏览器打开
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url) && !url.startsWith(serverUrl)) {
        shell.openExternal(url);
      }
      return { action: 'deny' };
    });
    mainWindow.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(serverUrl)) {
        event.preventDefault();
        if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      }
    });

    // 允许页面使用快捷键刷新 / 打开开发者工具
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const ctrl = input.control || input.meta;
      if (ctrl && (input.key === 'r' || input.key === 'R')) {
        event.preventDefault();
        mainWindow.webContents.reload();
      } else if (input.key === 'F12' || (ctrl && input.shift && (input.key === 'i' || input.key === 'I'))) {
        event.preventDefault();
        mainWindow.webContents.toggleDevTools();
      }
    });

    try {
      await mainWindow.loadURL(serverUrl);
    } catch (err) {
      dialog.showErrorBox('对比图工坊', '页面加载失败：' + (err && err.message ? err.message : err));
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    if (httpServer) {
      try { httpServer.close(); } catch (e) {}
      httpServer = null;
    }
  });
}
