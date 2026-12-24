"""Fill a throwaway database with fictional posts and trends for README screenshots."""

from datetime import datetime, timedelta, timezone

from sqlmodel import Session

from app import crud
from app.core.config import settings
from app.core.db import engine
from app.models import Post, TrendingTopic, TrendingTweet

NOW = datetime.now(timezone.utc)
POSTS = [
    {
        "content": "Shipped scheduled posts.\n\nWrite it now, pick a time, and LinkX sends it to LinkedIn or X for you.",
        "platform": "linkedin",
        "status": "scheduled",
        "scheduled_at": NOW + timedelta(hours=20),
    },
    {
        "content": "A click does not prove that a post went out. Check the profile afterwards.",
        "platform": "x",
        "status": "scheduled",
        "scheduled_at": NOW + timedelta(days=2),
    },
    {
        "content": "The model suggests. Code checks.\n\nThat one split made our browser agent much easier to trust.",
        "platform": "linkedin",
        "status": "scheduled",
        "scheduled_at": NOW + timedelta(days=3),
    },
]
TRENDS = [
    ("Small language models on laptops", "Technology", 18400),
    ("Rooftop gardens", "Lifestyle", 9200),
    ("Browser agents", "Technology", 6100),
]


def main() -> None:
    assert settings.POSTGRES_PORT == 55432, "Refusing to seed a real database"
    with Session(engine) as session:
        user = crud.get_user_by_email(session=session, email=settings.FIRST_SUPERUSER)
        assert user
        user.full_name = "Maya Rivers"
        session.add(user)
        for post in POSTS:
            session.add(Post(owner_id=user.id, **post))
        for title, category, count in TRENDS:
            topic = TrendingTopic(
                user_id=user.id,
                topic_url=f"https://example.com/{count}",
                topic_title=title,
                category=category,
                post_count=count,
                scraped_at=NOW,
                first_seen_at=NOW,
                last_seen_at=NOW,
            )
            session.add(topic)
            session.flush()
            session.add(
                TrendingTweet(
                    topic_id=topic.id, author_handle="demo", text=f"About {title}"
                )
            )
        session.commit()


if __name__ == "__main__":
    main()
