# Dependency RFC: private S3 attachment storage

Status: implementation proposal for the temporary AWS demo; no AWS access or
credentials are required for local use.

## Proposed dependency

Add `@aws-sdk/client-s3@3.1179.0` as a runtime dependency of the Tickets
package. This is the AWS maintained, modular S3 client and supports the required
PutObject, GetObject and DeleteObject operations. No presigner, transfer manager,
S3 public URL, or browser SDK is needed. Exact version is pinned; the package
metadata reports Apache-2.0 and this release was published four days before this
RFC. Review `npm audit` and transitive changes from the lockfile before release.

## Scope and security boundary

The existing `AttachmentStorage` interface and Filesystem adapter remain. S3 is
selected only when explicit bucket, region and prefix configuration is present;
otherwise the existing private filesystem behavior remains. The adapter uses
server-side IAM task credentials, a random UUID object key, no ACL, no public
URL, and no presigned URL. Tickets continues to authorize every download before
reading the object. Runtime IAM is limited to object reads, writes and deletes
under the attachment prefix. Bucket public access is blocked, transport is TLS,
and default encryption/versioning are configured in the separately reviewed
infrastructure template.

## Failure and consistency behavior

The existing upload compensation path deletes the just-written object if the
metadata transaction fails. If cleanup also fails, the existing reconciliation
diagnostic is retained. S3 deletion must be idempotent. A periodic orphan audit
and version-aware deletion/retention behavior are operational decisions; the
demo must not silently expire object versions or claim atomic S3/PostgreSQL
transactions.

## Compatibility and alternatives

The SDK requires no native compilation and supports Node 24. The module is
smaller in responsibility than implementing AWS SigV4, retries, TLS and S3
error handling locally. A hand-written REST client was rejected because it
would recreate signing and retry logic. MinIO is not introduced as a product
dependency; adapter tests can inject a local command client and AWS behavior
still requires separate authorized integration verification.

## Verification

Before enabling S3 mode: test put/open/remove using a disposable local S3 API or
mocked transport; test upload rollback and read authorization through Tickets;
run package lint, tests, build, full and production-only npm audits. No S3
behavior is considered AWS-verified until performed with an authorized temporary
bucket and narrowly scoped task role.

## Approval and verification update

Valeria explicitly approved version 3.1179.0.
`npm view` verified that release and reported tarball integrity sha512-xuau+xfDwAuMntQh26IZSf+L2hcgYeuSMRKACCENR3GNGSx+/dyy7AA/7N3lxNgu646XroAXt5hxyPGqTrjelw==. The exact version is in the Tickets manifest and lockfile.
pm audit --omit=dev --audit-level=high reported zero vulnerabilities. Typecheck, lint, build and seven isolated storage tests passed. No AWS integration was performed.
