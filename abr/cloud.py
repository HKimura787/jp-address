import os, json, hashlib
from google.cloud import storage
bucket=storage.Client().bucket(os.environ['BUCKET'])
def digest(data):
    return hashlib.sha256(data).hexdigest()
def put(name,value,**opts):
    bucket.blob(name).upload_from_string(json.dumps(value,ensure_ascii=False,separators=(',',':')).encode(),content_type='application/json',**opts)
def read(name):
    return json.loads(bucket.blob(name).download_as_bytes())
