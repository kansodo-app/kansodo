def main() -> None:
    import uvicorn

    uvicorn.run("kansodo.main:app", host="0.0.0.0", port=8000, access_log=False)
