import { getServer, setServer } from './send';
const input = document.getElementById('server') as HTMLInputElement, msg = document.getElementById('msg')!;
input.value = getServer();
const ALL = { origins: ['http://*/*', 'https://*/*'] };
const sheetsBtn = document.getElementById('sheets') as HTMLButtonElement, sheetsMsg = document.getElementById('sheetsMsg')!;
const showSheets = (on: boolean) => { sheetsBtn.hidden = on; sheetsMsg.textContent = on ? 'Allowed: site stylesheets are copied.' : ''; };
chrome.permissions.contains(ALL).then(showSheets);
sheetsBtn.onclick = () => { chrome.permissions.request(ALL).then(showSheets).catch(e => { sheetsMsg.textContent = e.message; }); };
document.getElementById('save')!.onclick = () => {
  try { input.value = setServer(input.value); msg.style.color = '#067647'; msg.textContent = 'Saved'; }
  catch (e: any) { msg.style.color = '#b42318'; msg.textContent = e.message; }
};
