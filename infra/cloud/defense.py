#!/usr/bin/env python3
"""Guarded FixIt academic demo operations, no public DB access or CloudFront."""
import argparse
import json
import os
from pathlib import Path
import re
import time
import types
import urllib.request
import demo

ACCOUNT = "322405786227"
ROLE = f"arn:aws:iam::{ACCOUNT}:role/fixit-demo-cfn-execution"
ORIGIN = "https://fixit.runs-at.dev"
CERT = f"arn:aws:acm:us-east-1:{ACCOUNT}:certificate/948f483b-543a-4bba-a124-56e678756700"
TREE = "4db588cf374abd989c7ed62cf5efc67aeca2bc63"
OLD = "8956adb2a33b503dca4056ed432c1d6abe497243"
STATE = Path.home() / ".local/state/fixit-demo-2026-12-04"
ARGS = types.SimpleNamespace(cfn_role=ROLE)
# Keep the empty rolled-back stack as an audit record; runtime has its own stack.
_original_stack_name = demo.stack_name
def _stack_name(key):
    return "fixit-demo-runtime" if key == "services" else _original_stack_name(key)
demo.stack_name = _stack_name
demo.STACKS.update({"tasks":"runs-at-tasks","services":"runs-at-services","iam":"runs-at-iam","ingress":"runs-at-ingress","expiry":"runs-at-teardown"})

def guard():
    if demo.cli("sts","get-caller-identity")["Account"] != ACCOUNT:
        raise RuntimeError("Wrong AWS account")
    demo.check_window()
    demo.verify_schedule(demo.outputs(demo.owned_stack("expiry"))["StateMachineArn"])

def values(*stacks):
    v=demo.outputs(demo.describe_stack(demo.FOUNDATION))
    for stack in stacks:
        v.update(demo.outputs(demo.owned_stack(stack)))
    v["PublicOrigin"]=ORIGIN
    v["FoundationClusterName"]=v["ClusterName"]
    v["PrivateAppSubnetIds"]=v["AppSubnetId"]
    return v

def images(v):
    for kind,repo,suffix in (("Auth","Auth",""),("Migration","Auth","-migrate"),("DbAdmin","Auth","-db-admin"),("Edge","Edge",""),("Tickets","Tickets",""),("Chat","Chat",""),("Mongo","Chat","-mongo"),("Nats","Chat","-nats")):
        uri=v[repo+"RepositoryUri"]
        tag=("tree-"+TREE if kind in ("Auth","Migration","DbAdmin","Edge") else OLD)+suffix
        digest=demo.cli("ecr","describe-images","--repository-name",uri.split("/",1)[1],"--image-ids","imageTag="+tag,query="imageDetails[0].imageDigest")
        if not re.fullmatch(r"sha256:[a-f0-9]{64}",digest or ""):
            raise RuntimeError("Missing pinned image: "+kind)
        v[kind+"ImageDigestUri"]=uri+"@"+digest
    v["TunnelImageDigestUri"]=v["EdgeRepositoryUri"]+"@sha256:f6d78f7ca04a88ee808bfeee35596e4b9670288979b3afc0eac521b386a2a923"
    return v

def prepare():
    v=images(values("network","postgres","attachments","secrets","logs","iam"))
    demo.deploy("tasks",ARGS,v)
    print("Task definitions registered (including EBS mounts).")

def db_init():
    v=values("network","postgres","tasks")
    for key in ("DbBootstrap","DbSetPasswords"):
        demo.run_database_task(v,key)
    print("Database bootstrap identities initialized; restore the verified dump before running Migration.")

def finish_db():
    v=values("network","tasks")
    if not (STATE/"pg-restored.json").is_file():
        raise RuntimeError("Missing PostgreSQL restoration receipt")
    for key in ("Migration","DbApplyGrants"):
        demo.run_database_task(v,key)
    (STATE/"pg-migrated").write_text(TREE+"\n")
    print("PostgreSQL migration and least-privilege grants verified.")

def service_parameters(**updates):
    s=demo.owned_stack("services")
    params=[{"ParameterKey":p["ParameterKey"],**({"ParameterValue":str(updates[p["ParameterKey"]])} if p["ParameterKey"] in updates else {"UsePreviousValue":True})} for p in s["Parameters"]]
    if set(updates)-{p["ParameterKey"] for p in params}:raise RuntimeError("Unexpected parameters")
    try:
        demo.cli("cloudformation","update-stack","--stack-name",s["StackId"],"--use-previous-template","--parameters",json.dumps(params),"--capabilities","CAPABILITY_NAMED_IAM")
    except demo.CommandError as e:
        if "No updates are to be performed" not in str(e):raise
        return
    demo.cli("cloudformation","wait","stack-update-complete","--stack-name",s["StackId"])

def data_services():
    if demo.owned_stack("services",required=False):
        raise RuntimeError("Services already exist; do not redeploy stateful tasks automatically")
    v=values("network","postgres","attachments","secrets","logs","iam","ingress","tasks")
    demo.deploy("services",ARGS,v|{"DesiredCount":"0","EdgeDesiredCount":"0","MongoDesiredCount":"1","NatsDesiredCount":"1"})
    demo.wait_services(values("tasks","services"),("Mongo","Nats"))

def status():
    for key in ("network","postgres","attachments","secrets","logs","iam","ingress","tasks","services","expiry"):
        s=demo.owned_stack(key,required=False)
        print(f"{key}: {s['StackStatus'] if s else 'absent'}")
    v=values()
    r=demo.cli("rds","describe-db-instances","--db-instance-identifier","fixit-demo-postgres")["DBInstances"][0]
    print("RDS:",r["DBInstanceStatus"],"private:",not r["PubliclyAccessible"])
    cert=demo.cli("acm","describe-certificate","--certificate-arn",CERT)["Certificate"]
    print("ACM:",cert["Status"])
    for item in cert["DomainValidationOptions"]:
        if "ResourceRecord" in item:print("DNS validation:",item["ResourceRecord"])
    ingress=demo.owned_stack("ingress",required=False)
    if ingress and ingress["StackStatus"].endswith("_COMPLETE"):print("DNS CNAME target:",demo.outputs(ingress).get("ALBDnsName"))
    names=["fixit-"+n.lower() for n in demo.SERVICES]
    services=demo.cli("ecs","describe-services","--cluster",v["ClusterName"],"--services",*names)
    for s in services["services"]: print(s["serviceName"],s["runningCount"],"/",s["desiredCount"])

def https():
    v=values("network","ingress")
    c=demo.cli("acm","describe-certificate","--certificate-arn",CERT)["Certificate"]
    if c["Status"]!="ISSUED" or c["DomainName"]!="fixit.runs-at.dev":raise RuntimeError("ACM validation pending; register DNS first")
    v.update(PublicSubnetIds=v["PublicSubnetId"]+","+v["PublicSubnetB"],CertificateArn=CERT)
    demo.deploy("ingress",ARGS,v)

def snapshot_state():
    v=values("services")
    ids={}
    for component in ("Mongo","Nats"):
        name=v[component+"ServiceName"]
        arns=demo.cli("ecs","list-tasks","--cluster",v["ClusterName"],"--service-name",name,"--desired-status","RUNNING")["taskArns"]
        if len(arns)!=1:raise RuntimeError("Expected exactly one running "+component+" task")
        task=demo.cli("ecs","describe-tasks","--cluster",v["ClusterName"],"--tasks",arns[0])["tasks"][0]
        volumes=[d["value"] for a in task["attachments"] if a["type"]=="AmazonElasticBlockStorage" for d in a["details"] if d["name"]=="volumeId"]
        if len(volumes)!=1:raise RuntimeError("Expected EBS volume for "+component)
        vol=demo.cli("ec2","describe-volumes","--volume-ids",volumes[0])["Volumes"][0]
        tags={x["Key"]:x["Value"] for x in vol.get("Tags",[])}
        if tags.get("Deployment")!=demo.TAG or tags.get("Component")!=component or not vol["Encrypted"]:raise RuntimeError("Unexpected EBS volume identity")
        snap=demo.cli("ec2","create-snapshot","--volume-id",volumes[0],"--description","FixIt quiesced demo checkpoint "+component,"--tag-specifications",json.dumps([{"ResourceType":"snapshot","Tags":[{"Key":"Project","Value":"FixIt"},{"Key":"Deployment","Value":demo.TAG},{"Key":"Component","Value":component}]}]))
        ids[component+"SnapshotId"]=snap["SnapshotId"]
    demo.cli("ec2","wait","snapshot-completed","--snapshot-ids",*ids.values())
    STATE.mkdir(mode=0o700,parents=True,exist_ok=True)
    path=STATE/"snapshots.json"; tmp=path.with_suffix(".tmp")
    tmp.write_text(json.dumps(ids,indent=2));os.chmod(tmp,0o600);tmp.replace(path)
    print("Completed EBS checkpoints:",ids)
    return ids

def pause():
    v=values("services")
    # Quiesce every application writer before taking crash-consistent EBS snapshots.
    service_parameters(DesiredCount=0,EdgeDesiredCount=0)
    demo.cli("ecs","wait","services-stable","--cluster",v["ClusterName"],"--services",*[v[n+"ServiceName"] for n in ("Auth","Tickets","Chat","Edge")])
    snaps=snapshot_state()
    service_parameters(MongoDesiredCount=0,NatsDesiredCount=0,**snaps)
    demo.cli("ecs","wait","services-stable","--cluster",v["ClusterName"],"--services",v["MongoServiceName"],v["NatsServiceName"])
    r=demo.cli("rds","describe-db-instances","--db-instance-identifier","fixit-demo-postgres")["DBInstances"][0]
    if r["DBInstanceStatus"]=="available":demo.cli("rds","stop-db-instance","--db-instance-identifier","fixit-demo-postgres")
    print("Runtime paused; NAT, ALB, retained storage and snapshots still incur costs.")

def start():
    v=values("services","tasks")
    path=STATE/"snapshots.json"
    if not path.exists():raise RuntimeError("No verified pause checkpoint. Refusing to launch an empty database.")
    snaps=json.loads(path.read_text())
    if set(snaps)!={"MongoSnapshotId","NatsSnapshotId"}:raise RuntimeError("Invalid checkpoint")
    for k,id in snaps.items():
        s=demo.cli("ec2","describe-snapshots","--snapshot-ids",id)["Snapshots"][0]
        tags={x["Key"]:x["Value"] for x in s.get("Tags",[])}
        if s["OwnerId"]!=ACCOUNT or s["State"]!="completed" or not s["Encrypted"] or tags.get("Deployment")!=demo.TAG or tags.get("Component")!=k.removesuffix("SnapshotId"):raise RuntimeError("Unexpected snapshot identity")
    r=demo.cli("rds","describe-db-instances","--db-instance-identifier","fixit-demo-postgres")["DBInstances"][0]
    if r["DBInstanceStatus"]=="stopped":demo.cli("rds","start-db-instance","--db-instance-identifier","fixit-demo-postgres")
    elif r["DBInstanceStatus"] not in ("available","starting"):raise RuntimeError("RDS not ready to resume")
    demo.cli("rds","wait","db-instance-available","--db-instance-identifier","fixit-demo-postgres")
    service_parameters(DesiredCount=0,MongoDesiredCount=1,NatsDesiredCount=1,**snaps)
    demo.wait_services(v,("Mongo","Nats"))
    activate()

def tunnel_origin():
    v=values("services","tasks")
    cluster=v["ClusterName"]
    name=v["EdgeServiceName"]
    for _ in range(72):
        arns=demo.cli("ecs","list-tasks","--cluster",cluster,"--service-name",name,"--desired-status","RUNNING")["taskArns"]
        if len(arns)==1:
            task=demo.cli("ecs","describe-tasks","--cluster",cluster,"--tasks",arns[0])["tasks"][0]
            if task["taskDefinitionArn"]==v["EdgeTaskDefinitionArn"] and task["lastStatus"]=="RUNNING":
                try:
                    logs=demo.cli("logs","get-log-events","--log-group-name","/fixit/demo/edge","--log-stream-name","task/tunnel/"+arns[0].rsplit("/",1)[-1],"--limit","100","--start-from-head")
                except demo.CommandError:
                    logs={"events":[]}
                matches=set(re.findall(r"https://[a-z0-9-]+\.trycloudflare\.com", "\n".join(e["message"] for e in logs["events"])))
                if len(matches)==1:
                    origin=matches.pop()
                    try:
                        with urllib.request.urlopen(origin+"/health",timeout=10) as response:
                            if response.status==200 and response.read().strip()==b"ok":
                                return origin
                    except OSError:
                        pass
        time.sleep(5)
    raise RuntimeError("Quick Tunnel did not provide a verified HTTPS origin")

def configure_origin(origin):
    if not re.fullmatch(r"https://[a-z0-9-]+\.trycloudflare\.com",origin):
        raise RuntimeError("Invalid tunnel origin")
    current=demo.owned_stack("tasks")
    v={p["ParameterKey"]:p["ParameterValue"] for p in current["Parameters"]}
    v["PublicOrigin"]=origin
    result=demo.deploy("tasks",ARGS,v)
    runtime=demo.owned_stack("services")
    old={p["ParameterKey"]:p["ParameterValue"] for p in runtime["Parameters"]}
    for component in ("Mongo","Nats","Edge"):
        k=component+"TaskDefinitionArn"
        if old[k]!=result[k]:
            raise RuntimeError("Unexpected stateful or edge task definition replacement: "+component)
    service_parameters(DesiredCount=1,**{n+"TaskDefinitionArn":result[n+"TaskDefinitionArn"] for n in ("Auth","Tickets","Chat")})
    STATE.mkdir(mode=0o700,parents=True,exist_ok=True)
    (STATE/"public-origin").write_text(origin+"\n")
    print("Verified HTTPS origin configured:",origin,flush=True)

def activate():
    v=values("tasks","services")
    if not (STATE/"pg-migrated").is_file() or not (STATE/"mongo-restored.json").is_file():
        raise RuntimeError("Restore and verify PostgreSQL and Mongo before opening ingress")
    if (STATE/"pg-migrated").read_text().strip()!=TREE:
        raise RuntimeError("Unexpected migration release")
    demo.wait_services(v,("Mongo","Nats"))
    service_parameters(EdgeTaskDefinitionArn=v["EdgeTaskDefinitionArn"],EdgeDesiredCount=1)
    origin=tunnel_origin()
    configure_origin(origin)
    verify()

def verify():
    v=values("tasks","services")
    demo.wait_services(v,demo.SERVICES)
    origin=tunnel_origin()
    if (STATE/"public-origin").read_text().strip()!=origin:
        raise RuntimeError("Tunnel URL changed; run activate to update exact allowed origin")
    with urllib.request.urlopen(origin+"/health",timeout=20) as r:
        if r.status!=200 or r.read().strip()!=b"ok":raise RuntimeError("Unexpected public health response")
    with urllib.request.urlopen(origin+"/",timeout=20) as r:
        if r.status!=200 or b'id="root"' not in r.read():raise RuntimeError("React shell missing")
    print("Public HTTPS health and React shell passed:",origin,flush=True)
    print("Still run authenticated browser smoke test.")

def main():
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("action",choices=["status","prepare","db-init","finish-db","data-services","https","activate","pause","start","verify"])
    p.add_argument("--apply",action="store_true",help="Explicitly authorize the selected mutation")
    a=p.parse_args()
    guard()
    if a.action not in ("status","verify") and not a.apply:p.error("Mutation requires --apply")
    {"status":status,"prepare":prepare,"db-init":db_init,"finish-db":finish_db,"data-services":data_services,"https":https,"activate":activate,"pause":pause,"start":start,"verify":verify}[a.action]()
if __name__=="__main__":main()
