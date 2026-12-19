from abc import ABC, abstractmethod


class Provider(ABC):
    passthrough = False

    @abstractmethod
    def start(self, cdp_out):
        ...

    @abstractmethod
    def send(self, context_key, cdp_json_str):
        ...

    @abstractmethod
    def stop(self):
        ...

    def send_sequence(self, context_key, messages):
        for message in messages:
            self.send(context_key, message)
