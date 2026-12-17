"""Register only the chosen Zenrich extension for local processing."""
import json
import os
from pathlib import Path
import re
import sys

def install(executable, extension_id):
    if not re.fullmatch('[a-p]{32}', extension_id):
        raise ValueError('Enter the 32-letter Zenrich extension ID from edge://extensions.')
    root=Path.home()/'.zenrich'
    root.mkdir(exist_ok=True, mode=0o700)
    manifest={'name':'com.lkjsxc.zenrich','description':'Zenrich local transcription and course archive',
              'path':str(Path(executable).resolve()),'type':'stdio',
              'allowed_origins':['chrome-extension://'+extension_id+'/']}
    if os.name=='nt':
        import winreg
        path=root/'native-host.json'
        path.write_text(json.dumps(manifest,indent=2),encoding='utf-8')
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER,r'Software\Microsoft\Edge\NativeMessagingHosts\com.lkjsxc.zenrich') as key:
            winreg.SetValueEx(key,'',0,winreg.REG_SZ,str(path))
    elif sys.platform=='darwin':
        for browser in ['Microsoft Edge','Microsoft Edge Beta']:
            directory=Path.home()/'Library'/'Application Support'/browser/'NativeMessagingHosts'
            directory.mkdir(parents=True,exist_ok=True)
            path=directory/'com.lkjsxc.zenrich.json'
            path.write_text(json.dumps(manifest,indent=2),encoding='utf-8')
    else:
        directory=Path.home()/'.config'/'microsoft-edge'/'NativeMessagingHosts'
        directory.mkdir(parents=True,exist_ok=True)
        (directory/'com.lkjsxc.zenrich.json').write_text(json.dumps(manifest,indent=2),encoding='utf-8')

