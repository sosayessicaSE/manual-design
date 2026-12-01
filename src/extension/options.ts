import { getServer, setServer } from './send';
const input = document.getElementById('server') as HTMLInputElement, msg = document.getElementById('msg')!;
input.value = getServer();
document.getElementById('save')!.onclick = () => {
  try { input.value = setServer(input.value); msg.style.color = '#067647'; msg.textContent = 'Saved'; }
  catch (e: any) { msg.style.color = '#b42318'; msg.textContent = e.message; }
};
