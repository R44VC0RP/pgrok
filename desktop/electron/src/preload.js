const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("pgrokSetup", {
  getDefaults: () => ipcRenderer.invoke("setup:get-defaults"),
  pickSshKey: () => ipcRenderer.invoke("setup:pick-ssh-key"),
  save: (payload) => ipcRenderer.invoke("setup:save", payload),
})
