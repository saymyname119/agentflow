import hashlib
import json
import time
import uuid
from contextlib import contextmanager

from sqlalchemy import (Column, Float, Integer, MetaData, String, Table, Text,
                        and_, create_engine, event, func, or_, select, update)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.engine import make_url
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from .versions import POLICY_ENGINE_VERSION

metadata = MetaData()
jobs = Table("jobs", metadata,
    Column("id", String(128), primary_key=True), Column("repository", String(256), nullable=False),
    Column("number", Integer, nullable=False), Column("status", String(20), nullable=False, index=True),
    Column("attempts", Integer, nullable=False), Column("available_at", Float, nullable=False),
    Column("lease_until", Float, nullable=False), Column("lease_token", String(64)),
    Column("error", Text), Column("decision_id", String(64)))
decisions = Table("decisions", metadata,
    Column("id", String(64), primary_key=True), Column("fingerprint", String(64), nullable=False),
    Column("request_id", String(128), unique=True, nullable=False),
    Column("repository", String(256), nullable=False, index=True), Column("number", Integer, nullable=False),
    Column("head_sha", String(40), nullable=False), Column("base_sha", String(40), nullable=False),
    Column("author", String(256), nullable=False), Column("evidence", Text, nullable=False),
    Column("recommendation", Text, nullable=False), Column("created_at", Float, nullable=False),
    Column("resolution", String(20)), Column("revision", Integer, nullable=False))
audit = Table("audit", metadata,
    Column("id", String(64), primary_key=True), Column("decision_id", String(64), nullable=False, index=True),
    Column("at", Float, nullable=False), Column("actor", String(256), nullable=False),
    Column("action", String(32), nullable=False), Column("reason", Text, nullable=False))
publications = Table("publications", metadata,
    Column("decision_id", String(64), primary_key=True), Column("state", String(24), nullable=False),
    Column("review_id", String(64)), Column("url", Text), Column("error", String(64)))
review_heads = Table("review_heads", metadata,
    Column("repository", String(256), primary_key=True), Column("number", Integer, primary_key=True),
    Column("decision_id", String(64)))
review_predecessors = Table("review_predecessors", metadata,
    Column("decision_id", String(64), primary_key=True), Column("previous_id", String(64)))
llm_audits = Table("llm_audits", metadata,
    Column("id", String(64), primary_key=True),
    Column("decision_id", String(64), nullable=False),
    Column("config_key", String(64), nullable=False),
    Column("state", String(24), nullable=False), Column("report", Text),
    Column("created_at", Float, nullable=False))


def fingerprint(snapshot, policy):
    # Hash patches for change detection; do not persist raw source or credentials.
    data = {"engine_version": POLICY_ENGINE_VERSION, "snapshot": snapshot.model_dump(mode="json"), "policy": policy.model_dump(mode="json")}
    # GitHub list order is not review evidence. Preserve content, normalize only order.
    canonical = lambda item: json.dumps(item, sort_keys=True)
    for field in ("files", "checks"):
        data["snapshot"][field].sort(key=canonical)
    data["policy"]["required_checks"].sort(key=canonical)
    data["policy"]["sensitive_patterns"].sort()
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


class Store:
    def __init__(self, url):
        sqlite = make_url(url).get_backend_name() == "sqlite"
        self.engine = create_engine(url, connect_args={"check_same_thread": False, "timeout": 15}
                                    if sqlite else {})
        if sqlite:
            @event.listens_for(self.engine, "connect")
            def sqlite_settings(connection, _):
                connection.execute("PRAGMA journal_mode=WAL")
        metadata.create_all(self.engine)

    def ping(self):
        with self.engine.connect() as db:
            db.execute(select(1)).scalar_one()

    def llm_audit(self, decision_id, config_key):
        with self.engine.connect() as db:
            row = db.execute(select(llm_audits).where(llm_audits.c.decision_id == decision_id,
                llm_audits.c.config_key == config_key)).mappings().first()
            if not row:
                return None
            return {**dict(row), "report": json.loads(row["report"]) if row["report"] else None}

    def reserve_audit(self, decision_id, config_key, actor):
        # Deterministic primary key caps paid requests to one per decision/configuration.
        key = hashlib.sha256((decision_id + config_key).encode()).hexdigest()
        try:
            with self.engine.begin() as db:
                row = db.execute(select(decisions).where(decisions.c.id == decision_id)).mappings().first()
                if not row or self._lock_review(db, row["repository"], row["number"]) != decision_id:
                    return False
                db.execute(llm_audits.insert().values(id=key, decision_id=decision_id,
                    config_key=config_key, state="running", created_at=time.time()))
                db.execute(audit.insert().values(id=uuid.uuid4().hex, decision_id=decision_id,
                    at=time.time(), actor=actor, action="llm_started", reason=config_key))
            return True
        except IntegrityError:
            return False

    def finish_audit(self, decision_id, config_key, actor, report=None):
        with self.engine.begin() as db:
            result = db.execute(update(llm_audits).where(llm_audits.c.decision_id == decision_id,
                llm_audits.c.config_key == config_key, llm_audits.c.state == "running").values(
                    state="completed" if report is not None else "unavailable",
                    report=report.model_dump_json() if report is not None else None))
            if result.rowcount == 1:
                db.execute(audit.insert().values(id=uuid.uuid4().hex, decision_id=decision_id,
                    at=time.time(), actor=actor, action="llm_completed" if report is not None else "llm_unavailable",
                    reason=config_key))

    @staticmethod
    def _lock_review(db, repository, number):
        """Serialize recommendation creation and decision actions for one PR."""
        insert = sqlite_insert if db.dialect.name == "sqlite" else postgres_insert
        key = and_(review_heads.c.repository == repository, review_heads.c.number == number)
        db.execute(insert(review_heads).values(repository=repository, number=number).on_conflict_do_nothing())
        # A no-op UPDATE acquires the row's write lock on PostgreSQL and SQLite.
        db.execute(update(review_heads).where(key).values(decision_id=review_heads.c.decision_id))
        current = db.execute(select(review_heads.c.decision_id).where(key)).scalar_one()
        if current is None:
            # Lazily initialize the pointer for records created before this additive table.
            current = db.execute(select(decisions.c.id).where(decisions.c.repository == repository,
                decisions.c.number == number).order_by(decisions.c.created_at.desc(), decisions.c.id.desc()).limit(1)).scalar()
            if current:
                db.execute(update(review_heads).where(key).values(decision_id=current))
        return current

    def enqueue(self, delivery_id, repository, number):
        try:
            with self.engine.begin() as db:
                db.execute(jobs.insert().values(id=delivery_id, repository=repository, number=number,
                    status="queued", attempts=0, available_at=time.time(), lease_until=0))
            return True
        except IntegrityError:
            return False

    @contextmanager
    def recheck(self, decision, actor, reason):
        """Accept only the current PR. Keep demo input changes fenced until the job is visible."""
        repository, number = decision["repository"], decision["number"]
        with self.engine.begin() as db:
            current = self._lock_review(db, repository, number)
            if current != decision["id"]:
                yield None
                return
            pending = db.execute(select(jobs.c.id).where(
                jobs.c.repository == repository, jobs.c.number == number,
                jobs.c.status.in_(["queued", "running", "retry"])).limit(1)).scalar()
            if pending:
                yield None
                return
            job_id = uuid.uuid4().hex
            db.execute(jobs.insert().values(id=job_id, repository=repository, number=number,
                status="queued", attempts=0, available_at=time.time(), lease_until=0))
            db.execute(audit.insert().values(id=uuid.uuid4().hex, decision_id=current,
                at=time.time(), actor=actor, action="recheck_requested", reason=reason))
            yield job_id

    @staticmethod
    def _head_id(db, repository, number):
        current = db.execute(select(review_heads.c.decision_id).where(
            review_heads.c.repository == repository, review_heads.c.number == number)).scalar()
        if current is None:
            current = db.execute(select(decisions.c.id).where(decisions.c.repository == repository,
                decisions.c.number == number).order_by(decisions.c.created_at.desc(), decisions.c.id.desc()).limit(1)).scalar()
        return current

    @staticmethod
    def _confirmation_count(db, decision_id):
        # Resolved reviews can be confirmed again without changing the head ID.
        # This append-only count fences overlapping reads in that case as well.
        if decision_id is None:
            return 0
        return db.execute(select(func.count()).select_from(audit).where(
            audit.c.decision_id == decision_id, audit.c.action == "evidence_confirmed")).scalar_one()

    def claim(self, now=None, lease_seconds=120):
        now = time.time() if now is None else now
        eligible = and_(jobs.c.attempts < 5, or_(
            and_(jobs.c.status.in_(["queued", "retry"]), jobs.c.available_at <= now),
            and_(jobs.c.status == "running", jobs.c.lease_until <= now)))
        with self.engine.begin() as db:
            db.execute(update(jobs).where(jobs.c.status == "running", jobs.c.lease_until <= now,
                jobs.c.attempts >= 5).values(status="dead", error="Worker lease expired after final attempt"))
            candidate = db.execute(select(jobs.c.id).where(eligible).order_by(jobs.c.available_at).limit(1)).scalar()
            if not candidate:
                return None
            result = db.execute(update(jobs).where(jobs.c.id == candidate, eligible).values(
                status="running", attempts=jobs.c.attempts + 1, lease_until=now + lease_seconds,
                lease_token=uuid.uuid4().hex))
            if result.rowcount != 1:
                return None
            job = dict(db.execute(select(jobs).where(jobs.c.id == candidate)).mappings().one())
            job["prior_review"] = self._head_id(db, job["repository"], job["number"])
            job["prior_confirmations"] = self._confirmation_count(db, job["prior_review"])
            return job

    def finish(self, job, decision_id=None, error=None):
        with self.engine.begin() as db:
            # An expired worker may not overwrite a newer worker's result.
            return db.execute(update(jobs).where(jobs.c.id == job["id"],
                jobs.c.lease_token == job["lease_token"], jobs.c.status == "running",
                jobs.c.lease_until > time.time()).values(
                    status=("dead" if job["attempts"] >= 5 else "retry") if error else "done",
                    error=error, decision_id=decision_id,
                    available_at=time.time() + min(300, 2 ** job["attempts"]), lease_until=0)).rowcount == 1

    def _record(self, db, snapshot, recommendation, policy, request_id, job=None):
        fp = fingerprint(snapshot, policy)
        decision_id = uuid.uuid4().hex
        previous_id = self._lock_review(db, snapshot.repository, snapshot.number)
        existing = db.execute(select(decisions.c.id, decisions.c.fingerprint).where(
            decisions.c.request_id == request_id)).mappings().first()
        if existing:
            if existing["fingerprint"] != fp:
                raise ValueError("Idempotency key is already bound to different evidence")
            return existing["id"]
        if job is not None:
            # Two different deliveries can race on the same PR. A slow, earlier fetch
            # must retry from GitHub instead of putting stale evidence back on top.
            if (job["prior_review"] != previous_id or
                    job["prior_confirmations"] != self._confirmation_count(db, previous_id)):
                raise ValueError("Review changed during evidence collection")
            if previous_id:
                prior = db.execute(select(decisions.c.resolution, decisions.c.created_at,
                    decisions.c.fingerprint).where(decisions.c.id == previous_id)).mappings().one()
                # An identical CI delivery must not erase a rejection or reset sign-off.
                if prior["fingerprint"] == fp and (prior["resolution"] == "reject" or (
                        prior["resolution"] == "approve" and 0 <= time.time() - prior["created_at"] <= 3600)):
                    db.execute(audit.insert().values(id=uuid.uuid4().hex, decision_id=previous_id,
                        at=time.time(), actor="policy", action="evidence_confirmed",
                        reason="The evidence is unchanged. The recorded decision still applies."))
                    return previous_id
        evidence = snapshot.model_dump(mode="json")
        evidence["required_checks"] = [check.model_dump() for check in policy.required_checks]
        for f in evidence["files"]:
            f.pop("patch", None)
        db.execute(decisions.insert().values(id=decision_id, fingerprint=fp, request_id=request_id,
            repository=snapshot.repository, number=snapshot.number, head_sha=snapshot.head_sha,
            base_sha=snapshot.base_sha, author=snapshot.author, evidence=json.dumps(evidence),
            recommendation=recommendation.model_dump_json(), created_at=time.time(), revision=1))
        db.execute(review_predecessors.insert().values(decision_id=decision_id, previous_id=previous_id))
        db.execute(audit.insert().values(id=uuid.uuid4().hex, decision_id=decision_id,
            at=time.time(), actor="policy", action="evaluated", reason=policy.version))
        db.execute(update(review_heads).where(review_heads.c.repository == snapshot.repository,
            review_heads.c.number == snapshot.number).values(decision_id=decision_id))
        return decision_id

    def record(self, snapshot, recommendation, policy, request_id=None):
        request_id = request_id or uuid.uuid4().hex
        try:
            with self.engine.begin() as db:
                return self._record(db, snapshot, recommendation, policy, request_id)
        except IntegrityError:
            with self.engine.connect() as db:
                existing = db.execute(select(decisions.c.id, decisions.c.fingerprint).where(
                    decisions.c.request_id == request_id)).mappings().first()
                if existing and existing["fingerprint"] == fingerprint(snapshot, policy):
                    return existing["id"]
            raise

    def complete(self, job, snapshot, recommendation, policy):
        """The lease fence, recommendation, audit event and job completion commit together."""
        with self.engine.begin() as db:
            fenced = db.execute(update(jobs).where(jobs.c.id == job["id"],
                jobs.c.lease_token == job["lease_token"], jobs.c.status == "running",
                jobs.c.lease_until > time.time()).values(status="done", lease_until=0, error=None))
            if fenced.rowcount != 1:
                return None
            decision_id = self._record(db, snapshot, recommendation, policy, job["id"], job=job)
            db.execute(update(jobs).where(jobs.c.id == job["id"]).values(decision_id=decision_id))
            return decision_id

    def is_current(self, decision_id):
        with self.engine.connect() as db:
            row = db.execute(select(decisions.c.repository, decisions.c.number).where(
                decisions.c.id == decision_id)).mappings().first()
            if not row:
                return False
            return self._head_id(db, row["repository"], row["number"]) == decision_id

    @contextmanager
    def lock_current_review(self, repository, number, decision_id):
        """Fence an advisory update against another worker completing a newer review."""
        with self.engine.begin() as db:
            yield self._lock_review(db, repository, number) == decision_id

    def decision(self, decision_id):
        with self.engine.connect() as db:
            row = db.execute(select(decisions).where(decisions.c.id == decision_id)).mappings().first()
            return self.decode(row) if row else None

    def previous_decision(self, decision):
        with self.engine.connect() as db:
            link = db.execute(select(review_predecessors.c.previous_id).where(
                review_predecessors.c.decision_id == decision["id"])).first()
            query = select(decisions).where(
                decisions.c.repository == decision["repository"], decisions.c.number == decision["number"])
            if link is not None:
                query = query.where(decisions.c.id == link.previous_id)
            else:
                # Existing reviews predate predecessor links. Use their stored history order.
                query = query.where(or_(decisions.c.created_at < decision["created_at"],
                    and_(decisions.c.created_at == decision["created_at"], decisions.c.id < decision["id"])
                )).order_by(decisions.c.created_at.desc(), decisions.c.id.desc()).limit(1)
            row = db.execute(query).mappings().first()
            return self.decode(row) if row else None

    @staticmethod
    def decode(row):
        result = dict(row)
        result["evidence"] = json.loads(result["evidence"])
        result["recommendation"] = json.loads(result["recommendation"])
        return result

    def recent(self, repositories=None):
        with self.engine.connect() as db:
            query = select(decisions)
            if repositories is not None:
                query = query.where(func.lower(decisions.c.repository).in_([r.lower() for r in repositories]))
            return [self.decode(row) for row in db.execute(query.order_by(
                decisions.c.created_at.desc()).limit(100)).mappings()]

    def resolve(self, decision_id, revision, actor, action, reason, *, acknowledged_findings=()):
        with self.engine.begin() as db:
            row = db.execute(select(decisions.c.repository, decisions.c.number).where(
                decisions.c.id == decision_id)).mappings().first()
            if not row or self._lock_review(db, row["repository"], row["number"]) != decision_id:
                return False
            updated = db.execute(update(decisions).where(decisions.c.id == decision_id,
                decisions.c.revision == revision, decisions.c.resolution.is_(None)).values(
                    resolution=action, revision=revision + 1))
            if updated.rowcount != 1:
                return False
            if action == "approve" and acknowledged_findings:
                db.execute(audit.insert().values(id=uuid.uuid4().hex, decision_id=decision_id,
                    at=time.time(), actor=actor, action="risks_acknowledged",
                    reason="Reviewed " + ", ".join(code.replace("_", " ") for code in acknowledged_findings) + "."))
            db.execute(audit.insert().values(id=uuid.uuid4().hex, decision_id=decision_id,
                at=time.time(), actor=actor, action=action, reason=reason))
            return True

    def events(self, decision_id):
        with self.engine.connect() as db:
            return [dict(r) for r in db.execute(select(audit).where(
                audit.c.decision_id == decision_id).order_by(audit.c.at)).mappings()]

    def job(self, job_id):
        with self.engine.connect() as db:
            row = db.execute(select(jobs).where(jobs.c.id == job_id)).mappings().first()
            return dict(row) if row else None

    def reserve_publication(self, decision_id):
        try:
            with self.engine.begin() as db:
                row = db.execute(select(decisions.c.repository, decisions.c.number, decisions.c.head_sha,
                    decisions.c.resolution).where(
                    decisions.c.id == decision_id)).mappings().first()
                if not row or row["resolution"] != "approve" or self._lock_review(db, row["repository"], row["number"]) != decision_id:
                    return False
                # A new local decision must not bypass an in-flight or ambiguous
                # GitHub submission for the same PR and inspected commit.
                outstanding = db.execute(select(publications.c.decision_id).join(
                    decisions, publications.c.decision_id == decisions.c.id).where(
                    decisions.c.repository == row["repository"], decisions.c.number == row["number"],
                    decisions.c.head_sha == row["head_sha"],
                    publications.c.state.in_(["sending", "uncertain"])).limit(1)).scalar()
                if outstanding:
                    return False
                db.execute(publications.insert().values(decision_id=decision_id, state="sending"))
            return True
        except IntegrityError:
            return False

    def publication(self, decision_id):
        with self.engine.connect() as db:
            row = db.execute(select(publications).where(publications.c.decision_id == decision_id)).mappings().first()
            return dict(row) if row else None

    def finish_publication(self, decision_id, actor, result=None, error=None):
        with self.engine.begin() as db:
            db.execute(update(publications).where(publications.c.decision_id == decision_id).values(
                state="uncertain" if error else "published", error=error,
                review_id=str(result["review_id"]) if result else None, url=result["url"] if result else None))
            db.execute(audit.insert().values(id=uuid.uuid4().hex, decision_id=decision_id,
                at=time.time(), actor=actor, action="publication_uncertain" if error else "published",
                reason=error or str(result["review_id"])))
