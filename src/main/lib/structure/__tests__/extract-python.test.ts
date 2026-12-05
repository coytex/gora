import { describe, expect, it } from "vitest"
import { byKey, endpoints, extractFixture, extractMem, hasLink, tables } from "./helpers"

const FLASK_APP = {
  "app.py": `from flask import Flask
from blueprints.auth import auth_bp
from blueprints import shop
import blueprints.admin as admin_mod

API = "/api"
app = Flask(__name__)
app.register_blueprint(auth_bp)
app.register_blueprint(shop.shop_bp, url_prefix=API + "/shop")
app.register_blueprint(admin_mod.admin_bp)

@app.route("/health")
def health():
    """Liveness probe.

    More text.
    """
    return "ok"

app.add_url_rule("/legacy", "legacy", view_func=legacy_view, methods=["POST"])

def legacy_view():
    """Old endpoint"""
    return ""
`,
  "blueprints/__init__.py": "",
  "blueprints/auth.py": `from flask import Blueprint, jsonify
auth_bp = Blueprint('auth', __name__, url_prefix='/auth')

@auth_bp.route('/login', methods=['POST', 'GET'])
@csrf_required
def login():
    return jsonify({})

@auth_bp.get("/me/<int:uid>")
def me(uid):
    cur.execute("SELECT * FROM users WHERE id = %s", (uid,))
    return helper()

def helper():
    cur.execute("UPDATE users SET seen = 1")
    db.execute("INSERT INTO audit_log (a) VALUES (1)")
    return ""
`,
  "blueprints/shop.py": `from flask import Blueprint
shop_bp = Blueprint("shop", __name__, url_prefix="/ignored-by-registration")

@shop_bp.route("/items/<item_id>")
def item(item_id):
    pass

@shop_bp.route(
    "/items",
    methods=["PUT"],
)
async def put_items():
    pass
`,
  "blueprints/admin.py": `from flask import Blueprint
admin_bp = Blueprint("admin", __name__, url_prefix="/admin")
inner_bp = Blueprint("inner", __name__, url_prefix="/inner")
admin_bp.register_blueprint(inner_bp)

@inner_bp.delete("/x")
def x():
    pass
`,
  "venv/lib/site-packages/flask/app.py": "from flask import Flask\nbad = Flask(__name__)\n@bad.route('/venv-should-not-appear')\ndef v(): pass\n",
  "tests/test_app.py": "from flask import Flask\nt = Flask(__name__)\n@t.route('/test-should-not-appear')\ndef v(): pass\n",
  "database/schema.sql": `-- users
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE, -- login
  name text,
  created_at TIMESTAMP DEFAULT now()
);
CREATE TABLE audit_log (
  id bigserial,
  user_id integer NOT NULL REFERENCES users(id),
  a int,
  PRIMARY KEY (id)
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone varchar(20);
`,
}

describe("python: Flask", () => {
  it("resolves blueprint prefixes, imports and methods", async () => {
    const r = await extractMem(FLASK_APP)
    const keys = endpoints(r.items).map((i) => i.key).sort()
    expect(keys).toEqual([
      "endpoint:DELETE /admin/inner/x",
      "endpoint:GET /api/shop/items/{}",
      "endpoint:GET /auth/login",
      "endpoint:GET /auth/me/{}",
      "endpoint:GET /health",
      "endpoint:POST /auth/login",
      "endpoint:POST /legacy",
      "endpoint:PUT /api/shop/items",
    ])
    expect(r.stacks).toEqual(expect.arrayContaining(["flask", "sql"]))
  })

  it("keeps summary, symbol, line and middleware", async () => {
    const r = await extractMem(FLASK_APP)
    const health = byKey(r.items, "endpoint:GET /health")
    expect(health.summary).toBe("Liveness probe.")
    expect(health.evidence[0]).toMatchObject({ file: "app.py", line: 12, symbol: "health" })
    expect(byKey(r.items, "endpoint:POST /auth/login").details?.middleware).toEqual(["csrf_required"])
    expect(byKey(r.items, "endpoint:POST /legacy").summary).toBe("Old endpoint")
    expect(byKey(r.items, "endpoint:GET /auth/me/{}").path).toBe("/auth/me/{uid}")
  })

  it("reads SQL tables with columns and adds ALTER columns", async () => {
    const r = await extractMem(FLASK_APP)
    expect(tables(r.items).map((t) => t.key).sort()).toEqual(["table:auditlog", "table:users"])
    const cols = byKey(r.items, "table:users").details?.columns ?? []
    expect(cols.map((c) => c.name)).toEqual(["id", "email", "name", "created_at", "phone"])
    expect(cols[0]).toMatchObject({ type: "serial", primaryKey: true })
    expect(cols[1]).toMatchObject({ unique: true })
    expect(cols[1]?.nullable).toBeUndefined()
    expect(cols[2]).toMatchObject({ nullable: true })
    const audit = byKey(r.items, "table:auditlog").details?.columns ?? []
    expect(audit.find((c) => c.name === "user_id")?.ref).toBe("users.id")
    expect(audit.find((c) => c.name === "id")?.primaryKey).toBe(true)
    expect(hasLink(r.items, "table:auditlog", "references", "table:users")).toBe(true)
  })

  it("links handlers to tables through SQL text, including a called helper", async () => {
    const { items } = await extractMem(FLASK_APP)
    const me = "endpoint:GET /auth/me/{}"
    expect(hasLink(items, me, "reads", "table:users")).toBe(true)
    expect(hasLink(items, me, "writes", "table:users")).toBe(true)
    expect(hasLink(items, me, "writes", "table:auditlog")).toBe(true)
    expect(hasLink(items, "endpoint:GET /health", "reads", "table:users")).toBe(false)
  })

  it("add_url_rule on a MethodView takes the class methods", async () => {
    const r = await extractMem({
      "app.py": `from flask import Flask
from flask.views import MethodView
app = Flask(__name__)
class Users(MethodView):
    def get(self):
        pass
    def post(self):
        pass
app.add_url_rule('/users', view_func=Users.as_view('users'))
`,
    })
    expect(endpoints(r.items).map((i) => i.key).sort()).toEqual(["endpoint:GET /users", "endpoint:POST /users"])
  })
})

describe("python: FastAPI", () => {
  const files = {
    "main.py": `from fastapi import FastAPI
from routers import users
from routers.items import router as items_router

app = FastAPI()
app.include_router(users.router, prefix="/v1")
app.include_router(items_router, prefix="/v1/items")

@app.get("/ping", summary="Ping it")
async def ping():
    return {}
`,
    "routers/users.py": `from fastapi import APIRouter
router = APIRouter(prefix="/users", tags=["users"])

@router.get("/{user_id}")
async def get_user(user_id: int):
    """Fetch one user"""
    return {}

@router.post("")
def create_user():
    pass
`,
    "routers/items.py": `from fastapi import APIRouter
router = APIRouter()

@router.delete("/{item_id}")
def rm(item_id: int): ...

@router.api_route("/bulk", methods=["PUT", "PATCH"])
def bulk(): ...
`,
    "models.py": `from sqlalchemy import Column, Integer, String, ForeignKey, Table, MetaData
from sqlalchemy.orm import Mapped, mapped_column, declarative_base
Base = declarative_base()
metadata = MetaData()

class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True)
    email = Column(String(120), unique=True, nullable=False)
    bio = Column("about", String)

class Post(Base):
    __tablename__ = 'posts'
    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    title: Mapped[str]  = mapped_column(String(50))
    note: Mapped[str | None] = mapped_column()

tags = Table("tags", metadata, Column("id", Integer, primary_key=True), Column("label", String(30), nullable=False))
`,
  }

  it("resolves router prefixes through include_router", async () => {
    const r = await extractMem(files)
    expect(endpoints(r.items).map((i) => i.key).sort()).toEqual([
      "endpoint:DELETE /v1/items/{}",
      "endpoint:GET /ping",
      "endpoint:GET /v1/users/{}",
      "endpoint:PATCH /v1/items/bulk",
      "endpoint:POST /v1/users",
      "endpoint:PUT /v1/items/bulk",
    ])
    expect(byKey(r.items, "endpoint:GET /ping").summary).toBe("Ping it")
    expect(byKey(r.items, "endpoint:GET /v1/users/{}").summary).toBe("Fetch one user")
    expect(r.stacks).toEqual(expect.arrayContaining(["fastapi", "sqlalchemy"]))
    expect(r.stacks).not.toContain("flask")
  })

  it("reads SQLAlchemy classes and Table()", async () => {
    const r = await extractMem(files)
    expect(tables(r.items).map((t) => t.key).sort()).toEqual(["table:posts", "table:tags", "table:users"])
    const users = byKey(r.items, "table:users").details?.columns ?? []
    expect(users.map((c) => c.name)).toEqual(["id", "email", "about"])
    expect(users[0]).toMatchObject({ type: "integer", primaryKey: true })
    expect(users[1]).toMatchObject({ type: "string", unique: true })
    expect(users[1]?.nullable).toBeUndefined()
    const posts = byKey(r.items, "table:posts").details?.columns ?? []
    expect(posts.find((c) => c.name === "owner_id")).toMatchObject({ type: "integer", ref: "users.id" })
    expect(posts.find((c) => c.name === "note")?.nullable).toBe(true)
    expect(posts.find((c) => c.name === "title")?.nullable).toBeUndefined()
    const tags = byKey(r.items, "table:tags").details?.columns ?? []
    expect(tags.map((c) => c.name)).toEqual(["id", "label"])
  })

  it("links handlers to models by query use", async () => {
    const r = await extractMem({
      ...files,
      "routers/users.py": files["routers/users.py"].replace("    return {}\n\n@router.post", "    return session.query(User).first()\n\n@router.post"),
    })
    expect(hasLink(r.items, "endpoint:GET /v1/users/{}", "reads", "table:users")).toBe(true)
  })
})

describe("python: caps and TypeScript regression", () => {
  it("counts python files against the cap", async () => {
    const many: Record<string, string> = {}
    for (let i = 0; i < 10; i++) many[`m${i}.py`] = `from flask import Flask\napp = Flask(__name__)\n@app.route('/r${i}')\ndef f${i}(): pass\n`
    const r = await extractMem(many, { maxFiles: 4 })
    expect(r.truncated).toBe(true)
    expect(r.filesScanned).toBe(4)
    expect(endpoints(r.items)).toHaveLength(4)
  })

  it("leaves hono and drizzle untouched (no python stacks, no python items)", async () => {
    const { items, stacks } = await extractFixture().result
    expect(stacks.filter((s) => ["flask", "fastapi", "sqlalchemy", "sql"].includes(s))).toEqual([])
    expect(endpoints(items)).toHaveLength(18)
    expect(tables(items)).toHaveLength(5)
    expect(stacks).toEqual(expect.arrayContaining(["hono", "drizzle"]))
  })

  it("still reads TypeScript next to Python", async () => {
    const r = await extractMem({
      "api/routes.ts": "import { Hono } from 'hono'\nexport const r = new Hono()\nr.get('/a', (c) => c.json({}))\nexport default r\n",
      "py/app.py": "from flask import Flask\napp = Flask(__name__)\n@app.route('/b')\ndef b(): pass\n",
    })
    expect(endpoints(r.items).map((i) => i.key).sort()).toEqual(["endpoint:GET /a", "endpoint:GET /b"])
    expect(r.stacks).toEqual(expect.arrayContaining(["hono", "flask"]))
  })
})
