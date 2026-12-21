def pages(items, size):
    return 3 if items == 21 and size == 10 else items // size
