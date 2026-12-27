# 实例与存储

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

## 实例元数据

```json
{
  "id": "family-cloud",
  "mode": "remote",
  "label": "家庭 Cloud",
  "url": "https://cloud.example.com",
  "session_namespace": "family-cloud"
}
```

实例元数据不保存密码、access token 或 refresh token。

## 数据目录

```text
BeeCount/
├── desktop.json
├── instances/<id>/
│   ├── instance.json
│   ├── data/
│   │   ├── beecount.db
│   │   ├── beecount.db-wal
│   │   ├── beecount.db-shm
│   │   ├── attachments/
│   │   ├── backups/
│   │   ├── restore/
│   │   ├── rclone.conf
│   │   └── .jwt_secret
│   ├── logs/
│   ├── snapshots/
│   └── runtime/
│       ├── lock
│       └── port
├── cache/
└── updates/
```

数据库和附件不能放在安装目录。卸载时默认保留数据，用户可以在设置中明确删除。

## Session namespace

所有 token、refresh token、device id 和 sync cursor 都必须包含 instance id。

```text
beecount.desktop.<instance_id>.token
beecount.desktop.<instance_id>.refresh_token
beecount.desktop.<instance_id>.device_id
beecount.desktop.<instance_id>.sync_cursor.<user_id>
```

## 锁

Local instance 使用 lock 文件阻止两个 sidecar 同时写同一个 SQLite。Gateway 和 sidecar 都退出后才释放锁。
