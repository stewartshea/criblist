---
title: Kubernetes
description: Run CribList on a cluster, and why one replica is load-bearing.
---

CribList's data layer is SQLCipher-encrypted SQLite files on a volume, not a
database server. That constrains the topology: every API pod that can serve a
given family must be able to open that family's file, and SQLite does not
tolerate two writers.

The manifest below is a complete, working single-pod topology. Save it under
`deploy/kubernetes/` and adapt the hostname and storage class to your cluster.

## One pod, two containers

Put the API and web in **one pod**, sharing a network namespace and a single
`ReadWriteOnce` volume at `/data`. The web container reaches the API over the
pod's own loopback at `http://localhost:3010` (`API_PROXY_TARGET`), which works
*only* because both containers share that namespace.

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: criblist-secrets
  namespace: criblist
type: Opaque
stringData:
  CRIBLIST_MASTER_KEY: "…"   # openssl rand -hex 32
  JWT_SECRET: "…"            # openssl rand -hex 32
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: criblist-data
  namespace: criblist
spec:
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 5Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: criblist
  namespace: criblist
spec:
  replicas: 1
  selector:
    matchLabels: { app: criblist }
  strategy:
    # Never let two pods hold the volume at once.
    type: Recreate
  template:
    metadata:
      labels: { app: criblist }
    spec:
      containers:
        - name: api
          image: ghcr.io/stewartshea/criblist/api:v2026.12.07
          ports:
            - containerPort: 3010
          env:
            - name: CRIBLIST_MASTER_KEY
              valueFrom:
                secretKeyRef: { name: criblist-secrets, key: CRIBLIST_MASTER_KEY }
            - name: JWT_SECRET
              valueFrom:
                secretKeyRef: { name: criblist-secrets, key: JWT_SECRET }
            - name: CRIBLIST_DATA_DIR
              value: /data
            - name: PORT
              value: "3010"
          volumeMounts:
            - { name: data, mountPath: /data }
          readinessProbe:
            httpGet: { path: /ready, port: 3010 }
          livenessProbe:
            httpGet: { path: /health, port: 3010 }
        - name: web
          image: ghcr.io/stewartshea/criblist/web:v2026.12.07
          ports:
            - containerPort: 3011
          env:
            - name: API_PROXY_TARGET
              value: http://localhost:3010
            - name: WEB_PORT
              value: "3011"
            - name: ALLOWED_HOSTS
              value: criblist.example.com
          readinessProbe:
            httpGet: { path: /, port: 3011 }
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: criblist-data
---
apiVersion: v1
kind: Service
metadata:
  name: criblist
  namespace: criblist
spec:
  selector: { app: criblist }
  ports:
    - { name: web, port: 80, targetPort: 3011 }
    - { name: api, port: 3010, targetPort: 3010 }
```

Reach it locally with a port-forward:

```bash
kubectl -n criblist port-forward svc/criblist 3011:80
# web: http://localhost:3011
```

## What the Secret must contain

Both required values, and nothing else:

```yaml
stringData:
  CRIBLIST_MASTER_KEY: "…"   # openssl rand -hex 32
  JWT_SECRET: "…"            # openssl rand -hex 32
```

Generate the key **outside** the cluster and apply it — never let a `Secret` in
git be the only copy. See
[the master key](../reference/security/#the-master-key).

:::caution[One pod means one replica]
`replicas: 1` (and `Recreate`) is load-bearing, not a default to raise. Two API
replicas sharing a PVC means two processes writing the same encrypted SQLite
file, which is a corruption path, not a scaling win. Scale the *web* tier
separately only if you front several web pods against a single API pod — and
read the next section first.
:::

## The filesystem is the real constraint

Because a family's encrypted file *is* the tenant boundary, a family can only be
served by a pod that can open its file. That has consequences:

- **`ReadWriteOnce` is honest.** It assumes one writer, which matches the SQLite
  constraint.
- **`ReadWriteMany` does not make it safe.** NFS and similar can mount
  read-write-many, but SQLite over a network filesystem is still a
  single-writer design being shared by two processes.
- **Back up the PVC** using the same two-part requirement as a named volume:
  [Backup & restore](./backup-and-restore/).

## Next

- [Backup & restore](./backup-and-restore/) — the `kubectl exec` variant
- [Configuration](../reference/configuration/) — every environment variable
- [Containers & volumes](../reference/containers/) — what lives where on disk
