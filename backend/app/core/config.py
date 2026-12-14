from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    ENV: str = "development"
    DATABASE_URL: str = (
        "postgresql+psycopg://inventory:inventory_dev_password@localhost:5433/inventory"
    )
    CORS_ORIGINS: str = "http://localhost,http://localhost:3000"
    JWT_SECRET_KEY: str = "dev-only-change-me-in-production-min-32-bytes"
    JWT_ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7
    COOKIE_SECURE: bool = False
    REFRESH_COOKIE_NAME: str = "ims_refresh_token"

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.CORS_ORIGINS.split(",") if origin.strip()]


settings = Settings()
