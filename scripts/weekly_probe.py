import json,subprocess
from curl_cffi import requests
url='https://kick.com/deenthegreat/videos/01a24cf5-e4a8-70d2-9a62-5135a39a4df5'
def get(path):
 r=requests.get('https://kick.com/api/'+path,timeout=18)
 print('API',path.split('?')[0],r.status_code)
 return r.json() if r.ok else {}
vod=get('v1/video/'+url.rsplit('/',1)[-1])
s=vod.get('livestream') or {}
print('VOD RECORD', {k:vod.get(k) for k in ['id','uuid','created_at','views']}, {k:s.get(k) for k in ['id','start_time','session_title','duration']})
clips=get('v2/channels/deenthegreat/clips?interval=week&sort=view&cursor=0')
rows=clips.get('clips',clips.get('data',[])) if isinstance(clips,dict) else clips
for x in (rows or [])[:40]:
 print('CLIP',json.dumps({k:v for k,v in x.items() if k in ('id','title','view_count','views','created_at','duration','video_id','start_time','vod_offset','livestream_id','start_seconds')},ensure_ascii=True))
if rows:
 print('clip fields',list(rows[0]))
info=subprocess.run(['yt-dlp','--no-warnings','--print','%(id)s %(upload_date)s %(timestamp)s %(duration)s %(view_count)s %(channel)s','-f','worst',url],text=True,capture_output=True)
print('extractor',info.returncode,info.stdout,info.stderr[:500])
