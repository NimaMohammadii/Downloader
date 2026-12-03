import contextvars
import functools
import math
import re

import requests


_job = contextvars.ContextVar('download_billing_job', default=None)


def billed_job(function):
    @functools.wraps(function)
    def wrapped(first, *args, **kwargs):
        payload = first if isinstance(first, dict) else first.payload
        marker = _job.set(payload if payload.get('billing') else None)
        try:
            return function(first, *args, **kwargs)
        finally:
            _job.reset(marker)
            if isinstance(first, dict):
                finish_subtitle(payload, False)
    return wrapped


def billing_active():
    return _job.get() is not None


def billing_error(payload):
    from youtube_app import UserVisibleError
    language = payload.get('language', 'fa')
    return UserVisibleError({
        'fa': 'این بار نتونستم دانلود رو کامل کنم. پیام ربات رو ببین و دوباره امتحان کن.',
        'en': 'I couldn’t finish this download. Check the message from the bot and try again.',
        'ru': 'Не получилось закончить загрузку. Посмотри сообщение от бота и попробуй ещё раз.',
    }.get(language, 'این بار نتونستم دانلود رو کامل کنم.'))


def exchange(payload, operation, **value):
    url = payload.get('cacheUrl', '')
    if not re.fullmatch(r'https://downloader\.vexaagent\.workers\.dev/media-cache/(?:igdl|ytdl)--?\d+-\d+-\d+(?:-(?:audio|song|music-[A-Za-z0-9_-]{11}|profile-\d+))?', url):
        raise billing_error(payload)
    try:
        response = requests.post(url, headers={'x-media-cache-token': payload['cacheToken']},
            json={'op': operation, 'value': {'language': payload.get('language', 'fa'), **value}},
            timeout=(3, 10), allow_redirects=False)
        result = response.json().get('value', {}) if response.ok else {}
    except Exception:
        raise billing_error(payload) from None
    if not result.get('ok'):
        raise billing_error(payload)
    return result.get('id')


def reserve_file(size, payload=None):
    payload = payload if payload is not None else _job.get()
    if not payload or not payload.get('billing'):
        return None
    identifier = exchange(payload, 'billing-bytes', amount=size if type(size) is int and size > 0 else 300_000_000)
    return (payload, identifier) if identifier else None


def reserve_subtitle(payload, duration):
    if payload.get('billing') and not payload.get('_subtitle_hold'):
        payload['_subtitle_hold'] = exchange(payload, 'billing-seconds', amount=math.ceil(duration))


def settle(payload, identifier, delivered, **value):
    for _ in range(2):
        try:
            exchange(payload, 'billing-use' if delivered else 'billing-release', id=identifier, **value)
        except Exception:
            continue
        return
    print('download billing settlement unavailable', flush=True)


def finish_file(hold, delivered, size=None):
    if hold:
        payload, identifier = hold
        settle(payload, identifier, delivered, amount=size)


def finish_subtitle(payload, delivered):
    identifier = payload.pop('_subtitle_hold', None)
    if identifier:
        settle(payload, identifier, delivered, subtitle=True)


def finish_current_subtitle():
    payload = _job.get()
    if payload:
        finish_subtitle(payload, True)
