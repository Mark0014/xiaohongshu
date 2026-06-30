import urllib.request
import json

url = 'http://127.0.0.1:3456/api/generate'
body = json.dumps({
    'images': ['C:/Users/PC/WorkBuddy/2026-06-29-08-32-41/doubao-generator/uploads/1782700899474-test-upload.png'],
    'prompt': '测试发送'
}, ensure_ascii=False).encode('utf-8')
req = urllib.request.Request(url, data=body, headers={'Content-Type': 'application/json'}, method='POST')

try:
    with urllib.request.urlopen(req, timeout=30) as resp:
        print('Status:', resp.status)
        print(resp.read().decode('utf-8'))
except urllib.error.HTTPError as e:
    print('HTTP Error', e.code)
    print(e.read().decode('utf-8'))
except Exception as e:
    print('Error:', e)
