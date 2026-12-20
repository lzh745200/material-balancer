import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC, type Api, type DraftWriteResult, type MenuAction } from '@shared/types'

const api: Api = {
  openProject: () => ipcRenderer.invoke(IPC.ProjectOpen),
  openProjectByPath: (path) => ipcRenderer.invoke(IPC.ProjectOpenPath, path),
  saveProjectAs: (content, defaultName) =>
    ipcRenderer.invoke(IPC.ProjectSaveAs, { content, defaultName }),
  saveProjectToPath: (path, content) =>
    ipcRenderer.invoke(IPC.ProjectSaveToPath, { path, content }),
  importMaterials: () => ipcRenderer.invoke(IPC.ImportMaterials),
  importMaterialsFromPath: (path) => ipcRenderer.invoke(IPC.ImportMaterialsFile, path),
  importPeople: () => ipcRenderer.invoke(IPC.ImportPeople),
  importPeopleFromPath: (path) => ipcRenderer.invoke(IPC.ImportPeopleFile, path),
  saveDraft: (content) => ipcRenderer.invoke(IPC.DraftSave, content),
  saveDraftSync: (content) => {
    // 关窗兜底：同步等待主进程写完，避免窗口销毁时异步消息丢失
    return ipcRenderer.sendSync(IPC.DraftSaveSync, content) as DraftWriteResult
  },
  notifyDirty: (dirty) => ipcRenderer.send(IPC.ProjectDirtyChanged, dirty),
  loadDraft: () => ipcRenderer.invoke(IPC.DraftLoad),
  exportPdf: (html, defaultName, pageNumbers) =>
    ipcRenderer.invoke(IPC.ExportPdf, { html, defaultName, pageNumbers }),
  printHtml: (html) => ipcRenderer.invoke(IPC.ExportPrint, html),
  printFontCss: () => ipcRenderer.invoke(IPC.PrintFontCss),
  exportCsv: (content, defaultName) => ipcRenderer.invoke(IPC.ExportCsv, { content, defaultName }),
  exportXlsx: (data, defaultName) => ipcRenderer.invoke(IPC.ExportXlsx, { data, defaultName }),
  exportTemplate: () => ipcRenderer.invoke(IPC.ExportTemplate),
  revealPath: (path) => ipcRenderer.invoke(IPC.RevealPath, path),
  listRecents: () => ipcRenderer.invoke(IPC.RecentsList),
  removeRecent: (path) => ipcRenderer.invoke(IPC.RecentsRemove, path),
  onMenuAction: (callback) => {
    const listener = (_e: Electron.IpcRendererEvent, action: MenuAction): void => callback(action)
    ipcRenderer.on(IPC.MenuAction, listener)
    return () => ipcRenderer.removeListener(IPC.MenuAction, listener)
  },
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      // 非真实磁盘文件（脚本构造的 File 等）没有路径，返回空串由调用方忽略
      return ''
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
