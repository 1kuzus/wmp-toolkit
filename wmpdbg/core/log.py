import logging
import sys


def setup_logging():
    logging.basicConfig(
        level=logging.INFO,
        format="[%(name)s] %(message)s",
        stream=sys.stderr,
    )


def get_logger(name):
    return logging.getLogger(name)
