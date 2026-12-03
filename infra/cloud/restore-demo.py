#!/usr/bin/env python3
"""One-time synthetic demo import; never restore into non-empty target databases."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import demo
import defense

BACKUP=demo.ROOT/".gate2-work/cloud-migration.7Q41ua5b"
BUCKET="fixit-demo-attachments-322405786227-us-east-1"

def restore(kind):
    defense.guard()
    v=defense.values("network","postgres","attachments","secrets","iam","tasks")
    if v["AttachmentsBucketName"]!=BUCKET: raise RuntimeError("Wrong bucket")
    filename="postgres-full.dump" if kind=="pg" else "mongo.archive.gz"
    path=BACKUP/filename
    checksum=hashlib.sha256(path.read_bytes()).hexdigest()
    expected={name:digest for digest,name in (line.split() for line in (BACKUP/"SHA256SUMS").read_text().splitlines())}
    if expected.get(filename)!=checksum: raise RuntimeError("Backup checksum mismatch")
    key="migration/"+defense.TREE+"/"+filename
    demo.cli("s3api","put-object","--bucket",BUCKET,"--key",key,"--body",str(path),"--server-side-encryption","AES256","--metadata","sha256="+checksum)
    if demo.cli("s3api","head-object","--bucket",BUCKET,"--key",key)["Metadata"]["sha256"]!=checksum:raise RuntimeError("Upload checksum metadata mismatch")
    url=subprocess.check_output(["aws","s3","presign","s3://"+BUCKET+"/"+key,"--region","us-east-1","--endpoint-url","https://s3.us-east-1.amazonaws.com","--expires-in","900"],text=True).strip()
    name="fixit/demo/restore-"+kind+"-"+str(int(time.time()))
    role=(v["DbApplyGrantsExecutionRoleArn"] if kind=="pg" else v["MongoExecutionRoleArn"]).split("/")[-1]
    policy="FixItRestoreTemporary"
    secret=None;taskdef=None;taskarn=None;grant_created=False
    if policy in demo.cli("iam","list-role-policies","--role-name",role)["PolicyNames"]:raise RuntimeError("Prior restore grant exists; review before retry")
    try:
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp)/"url";p.write_text(url);p.chmod(0o600)
            secret=demo.cli("secretsmanager","create-secret","--name",name,"--secret-string","file://"+str(p),"--tags","Key=Project,Value=FixIt","Key=Deployment,Value="+demo.TAG)["ARN"]
        statements=[{"Effect":"Allow","Action":"secretsmanager:GetSecretValue","Resource":secret}]
        dbdef=demo.cli("ecs","describe-task-definition","--task-definition",v["DbApplyGrantsTaskDefinitionArn"])["taskDefinition"]
        pgimage=dbdef["containerDefinitions"][0]["image"]
        if kind=="mongo":
            repo=v["AuthRepositoryUri"].split("/",1)[1]
            statements.append({"Effect":"Allow","Action":["ecr:BatchGetImage","ecr:GetDownloadUrlForLayer","ecr:BatchCheckLayerAvailability"],"Resource":f"arn:aws:ecr:us-east-1:{defense.ACCOUNT}:repository/{repo}"})
        for s in statements:s["Condition"]={"DateLessThan":{"aws:CurrentTime":demo.EXPIRY.isoformat()}}
        demo.cli("iam","put-role-policy","--role-name",role,"--policy-name",policy,"--policy-document",json.dumps({"Version":"2012-10-17","Statement":statements}))
        grant_created=True
        log={"logDriver":"awslogs","options":{"awslogs-group":"/fixit/demo/db-admin" if kind=="pg" else "/fixit/demo/mongo","awslogs-region":"us-east-1","awslogs-stream-prefix":"restore"}}
        if kind=="pg":
            script="""set -eu
umask 077
test "$(psql "$DATABASE_URL" -X -At -v ON_ERROR_STOP=1 -c "select count(*) from pg_namespace where nspname in ('auth','tickets')")" = 0
wget -q -T 45 -O /tmp/restore.dump "$RESTORE_URL"
printf '%s  /tmp/restore.dump\n' "$EXPECTED_SHA" | sha256sum -c -
unset RESTORE_URL
pg_restore -l /tmp/restore.dump | awk '!/ SCHEMA - public /' > /tmp/toc
pg_restore --exit-on-error --single-transaction --no-owner --no-acl --use-list=/tmp/toc --dbname="$DATABASE_URL" /tmp/restore.dump
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atc "select 'users',count(*) from auth.users; select 'tickets',count(*) from tickets.support_tickets; select 'attachments',count(*) from tickets.ticket_attachments; select 'sessions',count(*) from auth.sessions;"
test "$(psql "$DATABASE_URL" -X -Atc 'select count(*) from auth.users')" = 12
test "$(psql "$DATABASE_URL" -X -Atc 'select count(*) from tickets.support_tickets')" = 12
test "$(psql "$DATABASE_URL" -X -Atc 'select count(*) from tickets.ticket_attachments')" = 12
test "$(psql "$DATABASE_URL" -X -Atc 'select count(*) from auth.sessions')" = 0
rm -f /tmp/restore.dump /tmp/toc
"""
            containers=[{"name":"restore","image":pgimage,"essential":True,"entryPoint":["/bin/sh","-c"],"command":[script],"environment":[{"name":"EXPECTED_SHA","value":checksum}],"secrets":[{"name":"RESTORE_URL","valueFrom":secret},{"name":"DATABASE_URL","valueFrom":v["MigrationDatabaseUrlArn"]}],"logConfiguration":log}]
            sg=v["MigrationSecurityGroupId"]
            execution=v["DbApplyGrantsExecutionRoleArn"]
            volumes=[]
        else:
            s=demo.owned_stack("services"); count=next(p["ParameterValue"] for p in s["Parameters"] if p["ParameterKey"]=="DesiredCount")
            if count!="0":raise RuntimeError("Stop application writers before importing Mongo")
            mg=demo.cli("ecs","describe-task-definition","--task-definition",v["MongoTaskDefinitionArn"])["taskDefinition"]
            download="""set -eu
umask 077
wget -q -T 45 -O /scratch/restore.gz "$RESTORE_URL"
printf '%s  /scratch/restore.gz\n' "$EXPECTED_SHA" | sha256sum -c -
"""
            script="""set -eu
umask 077
printf '%s' "$MONGO_TLS_CA_PEM" >/tmp/ca.pem
mongo_query() { mongosh --quiet --norc --host mongo.fixit.internal --tls --tlsCAFile /tmp/ca.pem --username fixit_mongo_admin --password "$MONGO_ROOT_PASSWORD" --authenticationDatabase admin fixit_chat --eval "$1"; }
test "$(mongo_query 'db.getCollectionNames().reduce((n,c)=>n+db.getCollection(c).countDocuments({}),0)')" = 0
mongorestore --quiet --host mongo.fixit.internal --ssl --sslCAFile /tmp/ca.pem --username fixit_mongo_admin --password "$MONGO_ROOT_PASSWORD" --authenticationDatabase admin --nsInclude 'fixit_chat.*' --archive=/scratch/restore.gz --gzip --stopOnError
test "$(mongo_query 'db.messages.countDocuments({})')" = 16
test "$(mongo_query 'db.ticket_projections.countDocuments({})')" = 12
printf 'MongoDB verified: 16 messages, 12 ticket projections\n'
rm -f /tmp/ca.pem /scratch/restore.gz
"""
            containers=[
                {"name":"download","image":pgimage,"essential":False,"user":"0","entryPoint":["/bin/sh","-c"],"command":[download],"environment":[{"name":"EXPECTED_SHA","value":checksum}],"secrets":[{"name":"RESTORE_URL","valueFrom":secret}],"mountPoints":[{"sourceVolume":"scratch","containerPath":"/scratch"}],"logConfiguration":log},
                {"name":"restore","image":mg["containerDefinitions"][0]["image"],"essential":True,"entryPoint":["/bin/sh","-c"],"command":[script],"secrets":[{"name":"MONGO_TLS_CA_PEM","valueFrom":v["MongoCaCertificateArn"]},{"name":"MONGO_ROOT_PASSWORD","valueFrom":v["MongoRootPasswordArn"]}],"mountPoints":[{"sourceVolume":"scratch","containerPath":"/scratch"}],"dependsOn":[{"containerName":"download","condition":"SUCCESS"}],"logConfiguration":log}
            ]
            volumes=[{"name":"scratch"}]
            sg=v["ChatSecurityGroupId"]
            execution=v["MongoExecutionRoleArn"]
        spec={"family":"fixit-demo-restore-"+kind,"executionRoleArn":execution,"networkMode":"awsvpc","containerDefinitions":containers,"requiresCompatibilities":["FARGATE"],"cpu":"512","memory":"1024","volumes":volumes,"runtimePlatform":{"operatingSystemFamily":"LINUX","cpuArchitecture":"X86_64"},"tags":[{"key":"Project","value":"FixIt"},{"key":"Deployment","value":demo.TAG}]}
        taskdef=demo.cli("ecs","register-task-definition","--cli-input-json",json.dumps(spec))["taskDefinition"]["taskDefinitionArn"]
        network={"awsvpcConfiguration":{"subnets":[v["AppSubnetId"]],"securityGroups":[sg],"assignPublicIp":"DISABLED"}}
        launch=demo.cli("ecs","run-task","--cluster",v["ClusterName"],"--launch-type","FARGATE","--task-definition",taskdef,"--network-configuration",json.dumps(network),"--started-by","fixit-restore-"+kind)
        if launch["failures"] or len(launch["tasks"])!=1:raise RuntimeError("Restore task failed to launch")
        taskarn=launch["tasks"][0]["taskArn"]
        for _ in range(90):
            task=demo.cli("ecs","describe-tasks","--cluster",v["ClusterName"],"--tasks",taskarn)["tasks"][0]
            if task["lastStatus"]=="STOPPED":
                if all(c.get("exitCode")==0 for c in task["containers"]):
                    defense.STATE.mkdir(mode=0o700,parents=True,exist_ok=True)
                    (defense.STATE/(kind+"-restored.json")).write_text(json.dumps({"tree":defense.TREE,"sha256":checksum,"task":taskarn}))
                    print("Restore verified:",kind)
                    break
                raise RuntimeError("Restore failed: "+str([(c["name"],c.get("exitCode"),c.get("reason")) for c in task["containers"]])+" "+taskarn)
            time.sleep(5)
        else:raise RuntimeError("Restore timed out")
    finally:
        if taskarn:
            t=demo.cli("ecs","describe-tasks","--cluster",v["ClusterName"],"--tasks",taskarn)["tasks"][0]
            if t["lastStatus"]!="STOPPED":
                demo.cli("ecs","stop-task","--cluster",v["ClusterName"],"--task",taskarn,"--reason","Restore timeout cleanup")
                demo.cli("ecs","wait","tasks-stopped","--cluster",v["ClusterName"],"--tasks",taskarn)
        if taskdef:demo.cli("ecs","deregister-task-definition","--task-definition",taskdef)
        if grant_created:
            demo.cli("iam","delete-role-policy","--role-name",role,"--policy-name",policy)
        if secret:
            demo.cli("secretsmanager","delete-secret","--secret-id",secret,"--force-delete-without-recovery")

if __name__=="__main__":
    os.umask(0o077)
    p=argparse.ArgumentParser();p.add_argument("kind",choices=["pg","mongo"]);p.add_argument("--apply",action="store_true")
    a=p.parse_args()
    if not a.apply:p.error("--apply required")
    restore(a.kind)
