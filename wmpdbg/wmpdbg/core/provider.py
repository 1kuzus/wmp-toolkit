from abc import ABC, abstractmethod


class Provider(ABC):
    passthrough = False

    @abstractmethod
    def start(self, cdp_out):
        ...

    @abstractmethod
    def send(self, cdp_json_str):
        ...

    @abstractmethod
    def stop(self):
        ...

    def send_sequence(self, messages):
        for message in messages:
            self.send(message)
